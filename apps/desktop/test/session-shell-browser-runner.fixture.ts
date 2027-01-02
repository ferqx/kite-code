import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';
import { desktopContentSecurityPolicy } from '../electron/development';
import { desktopMarkdownDecoderAlias } from '../scripts/markdown-worker-resolution';
import type { NativeState } from '../src/native-bridge';
import type {} from './session-shell-browser.fixture';
import {
  verifyColdSessionToolbarWidth,
  verifyComposerHandoff,
  verifyFormControlStyles,
  verifyMcpCustomForms,
  verifyMcpFailureFeedback,
  verifyMcpSettingsProduct,
  verifyModelCatalogueNavigation,
  verifySessionShellGeometry,
  verifySettingsGeometry,
  verifySwitchGeometry,
  verifyWorktreeIndicator,
  verifyWorktreeNavigation,
} from './session-shell-geometry.fixture';
import {
  verifyPageNavigation,
  verifyScheduledTaskLayout,
  verifySessionRowActions,
  verifySidebarActions,
} from './sidebar-actions-browser.fixture';
import { verifyVisualize } from './visualize-browser.fixture';

// Explicit standalone fixture; it never loads Service, user data or the production diagnostics.
const directory = import.meta.dir;
const cache = path.resolve(directory, '../../../.cache');
mkdirSync(cache, { recursive: true });
const artifact = mkdtempSync(path.join(cache, 'session-shell-browser-'));
const output = path.join(artifact, 'dist');
const sessionActionsOnly = process.argv.includes('--session-actions');
const windowHeaderOnly = process.argv.includes('--window-header');
const shellDetailsOnly = process.argv.includes('--shell-details');
const permissionSwitchOnly = process.argv.includes('--permission-switch');
const visualizeOnly = process.argv.includes('--visualize');
const pageNavigationOnly = windowHeaderOnly || process.argv.includes('--page-navigation');
const scheduledLayoutOnly = process.argv.includes('--scheduled-layout');
const sidebarOnly = process.argv.includes('--sidebar-actions');
const externalValidator =
  sidebarOnly ||
  visualizeOnly ||
  sessionActionsOnly ||
  pageNavigationOnly ||
  scheduledLayoutOnly ||
  shellDetailsOnly ||
  permissionSwitchOnly;
const validatorFile = path.join(directory, '../../../packages/client/src/generated/validators.js');
await build({
  root: path.dirname(directory),
  configFile: false,
  worker: { format: 'es' },
  envFile: false,
  resolve: { alias: [desktopMarkdownDecoderAlias()] },
  plugins: [
    react(),
    tailwindcss(),
    ...(externalValidator
      ? [
          {
            name: 'session-shell-fixture-validators',
            enforce: 'pre' as const,
            resolveId(id: string) {
              return id === './generated/validators.js'
                ? { id: './validators.js', external: true }
                : null;
            },
          },
        ]
      : []),
  ],
  base: './',
  logLevel: 'error',
  define: { __KITE_DESKTOP_TEST_DIAGNOSTICS__: 'false', 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: output,
    emptyOutDir: false,
    ...(externalValidator ? { minify: false } : {}),
    lib: {
      entry: path.join(directory, 'session-shell-browser.fixture.tsx'),
      formats: ['es'],
      fileName: 'fixture',
      cssFileName: 'fixture',
    },
    target: 'esnext',
  },
});
if (externalValidator) await Bun.write(path.join(output, 'validators.js'), Bun.file(validatorFile));
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname === '/favicon.ico') return new Response(null, { status: 204 });
    if (pathname === '/')
      return new Response(
        '<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        {
          headers: {
            'content-type': 'text/html',
            ...(visualizeOnly
              ? { 'content-security-policy': desktopContentSecurityPolicy(null, true) }
              : {}),
          },
        },
      );
    const file = path.resolve(output, `.${pathname}`);
    if (!file.startsWith(output + path.sep)) return new Response(null, { status: 404 });
    return new Response(Bun.file(file));
  },
});
const browser = await chromium.launch({
  headless: true,
  chromiumSandbox: true,
  ...(process.argv.includes('--bundled-chromium') ? {} : { channel: 'chrome' }),
});

type Control =
  | 'title'
  | 'editor'
  | 'permission'
  | 'model'
  | 'rate'
  | 'action'
  | 'attach'
  | 'environment'
  | 'environmentStop'
  | 'sidebar';
type Item = {
  present: boolean;
  text: string;
  label: string;
  opacity: string;
  color: string;
  background: string;
  disabled: boolean;
  readOnly: boolean;
  rect: number[];
  same: boolean;
};
type Snapshot = Record<Control, Item>;
declare global {
  interface Window {
    captureShell: () => Snapshot;
    resetShellIdentity: () => void;
    permissionSwitch: {
      release(success: boolean): void;
      readback(): void;
      advancePermissionRevision(): void;
      confirm(accepted: boolean): void;
      awaitingConfirmation(): boolean;
      finishTrace(): ReturnType<Window['permissionSwitch']['sample']>[];
      sample(): {
        label: string | null;
        busy: boolean;
        locked: boolean;
        attempts: number;
        same: boolean;
        focused: boolean;
        permissionVisible: boolean;
        summary: string | null;
        summaryExpanded: boolean | null;
        summaryVisible: boolean;
        ring: string | null;
        unrelatedReads: string[];
        opacity: string;
        color: string;
        visible: string;
        disabled: boolean;
        value: string;
        scroll: number;
        messages: number;
        draftWarning: boolean;
        buttonOpacities: string[];
      };
    };
  }
}
const report = { browser: browser.version(), cases: [] as unknown[] };
const writes = new Set([
  'caller.prepare',
  'caller.submit',
  'permission.mode',
  'permission.trust',
  'submit',
  'conversation.create',
  'permission.prepare',
  'permission.submit',
  'input.prepare',
  'input.submit',
  'background.stop',
  'draft.write',
]);
try {
  const worktreeOnly = process.argv.includes('--worktree-indicator');
  const navigationOnly = process.argv.includes('--worktree-navigation');
  const modelsOnly = process.argv.includes('--model-navigation');
  const composerOnly = process.argv.includes('--composer-handoff');
  const layoutOnly = process.argv.includes('--composer-layout');
  const pluginSettingsOnly = process.argv.includes('--plugin-settings');
  const permissionAndForms = process.argv.includes('--permission-stability');
  const permissionOnly = permissionAndForms || permissionSwitchOnly;
  const menuOnly = permissionOnly || process.argv.includes('--composer-menu');
  const auditOnly = process.argv.includes('--session-audit');
  const focused =
    visualizeOnly ||
    worktreeOnly ||
    navigationOnly ||
    modelsOnly ||
    composerOnly ||
    layoutOnly ||
    pluginSettingsOnly ||
    menuOnly ||
    auditOnly ||
    sidebarOnly ||
    pageNavigationOnly ||
    scheduledLayoutOnly ||
    sessionActionsOnly ||
    shellDetailsOnly;
  if (visualizeOnly) report.cases.push(await verifyVisualize(browser, server.url, artifact));
  if (shellDetailsOnly) {
    const page = await browser.newPage({
      viewport: { width: 1680, height: 980 },
      locale: 'zh-CN',
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(new URL('/?shell-details&long-history', server.url).href);
    const detail = page.getByRole('region', { name: 'Shell 详情', exact: true });
    const outputText = detail.locator('.native-shell-output-text');
    const open = page.getByRole('button', { name: /^查看 Shell 详情：/ });
    const tabs = page.getByRole('tablist', { name: '浏览面板标签页' });
    const showSummary = page.getByRole('button', { name: '显示会话摘要' });
    if (await showSummary.isVisible()) await showSummary.click();
    await page.waitForFunction(
      () =>
        window.sessionShellFixture.requests.some(
          (request) => request.method === 'background.open',
        ) &&
        document.querySelector('[aria-label="会话摘要"]')?.matches('[aria-busy="true"]') === false,
    );
    assert.equal(await open.count(), 0);
    assert.equal(await page.getByRole('button', { name: '停止', exact: true }).count(), 0);
    await page.evaluate(() => window.sessionShellFixture.startShell());
    await open.waitFor();
    assert.equal(await open.count(), 1);
    const listName = open.locator('.background-execution-name');
    const commandA = "Write-Output '测试 a'\nWrite-Error '诊断 a'";
    await page.waitForFunction(() => window.sessionShellFixture.pending('shell-command') === 1);
    assert.equal(await listName.textContent(), 'Shell');
    assert.ok(await page.getByRole('button', { name: '停止', exact: true }).isEnabled());
    await page.evaluate(() => window.sessionShellFixture.holdShellCommand(false));
    await open.filter({ hasText: /Write-Output '测试 a'/ }).waitFor();
    assert.equal(await listName.textContent(), commandA);
    assert.equal(await listName.getAttribute('title'), commandA);
    assert.equal(
      await page.evaluate(() =>
        window.sessionShellFixture.requests.some(
          (request) => request.method === 'background.output.open',
        ),
      ),
      false,
    );
    const draft = page.locator('.composer [role="textbox"]');
    await page.waitForFunction(() =>
      document.querySelector('.composer [role="textbox"]')?.textContent?.includes('Draft A'),
    );
    const history = page.locator('.conversation-viewport');
    await history.evaluate((element) => {
      element.scrollTop = 96;
    });
    await page.evaluate(() => {
      window.sessionShellFixture.holdShellCommand(true);
      window.sessionShellFixture.hold();
    });
    await open.focus();
    await page.keyboard.press('Enter');
    await detail.waitFor();
    await page.waitForFunction(() => window.sessionShellFixture.pending('shell-output') === 1);
    assert.equal(await tabs.getByRole('tab').count(), 1);
    assert.equal(
      await detail.getByRole('region', { name: '已保存输出' }).getAttribute('aria-busy'),
      'true',
    );
    assert.equal(await detail.getByText('暂无已保存输出。').count(), 0);
    const commandText = detail.locator('.native-shell-command-text code');
    assert.equal(await commandText.count(), 0);
    const runningStatus = detail.getByText('运行中', { exact: true });
    const loadingStatusTop = (await runningStatus.boundingBox())?.y;
    await page.screenshot({ path: path.join(artifact, 'shell-output-loading.png') });
    await page.evaluate(() => window.sessionShellFixture.resume());
    await detail.getByText('Shell a 初始输出').waitFor();
    await detail.getByText('Shell a 诊断输出').waitFor();
    assert.equal(await commandText.count(), 0);
    assert.equal(await page.evaluate(() => window.sessionShellFixture.pending('shell-command')), 1);
    await page.evaluate(() => window.sessionShellFixture.holdShellCommand(false));
    await commandText.waitFor();
    assert.equal(await commandText.textContent(), commandA);
    const commandDisplay = await commandText.evaluate((node) => {
      const selection = window.getSelection()!;
      selection.selectAllChildren(node.parentNode!);
      const selected = selection.toString();
      selection.removeAllRanges();
      return { prompt: getComputedStyle(node, '::before').content, selected };
    });
    assert.equal(commandDisplay.prompt, '"$ " / ""');
    assert.equal(commandDisplay.selected, commandA);
    assert.equal(await detail.getByRole('button').count(), 0);
    assert.equal((await runningStatus.boundingBox())?.y, loadingStatusTop);
    const commandStyle = await detail.locator('.native-shell-command-text').evaluate((node) => {
      const { backgroundColor, borderBlockEndWidth, borderBlockStartWidth } =
        getComputedStyle(node);
      return { backgroundColor, borderBlockEndWidth, borderBlockStartWidth };
    });
    assert.deepEqual(commandStyle, {
      backgroundColor: 'rgba(0, 0, 0, 0)',
      borderBlockEndWidth: '1px',
      borderBlockStartWidth: '0px',
    });
    const historyAtOpen = await history.evaluate((element) => element.scrollTop);
    await open.click();
    assert.equal(await tabs.getByRole('tab').count(), 1);
    assert.equal(
      await outputText.textContent(),
      'Shell a 初始输出\nShell a 诊断输出\nListening on http://127.0.0.1:4173\n',
    );
    const outputColors = () =>
      outputText
        .locator('span')
        .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).color));
    assert.deepEqual(await outputColors(), [
      'rgb(23, 102, 66)',
      'rgb(255, 255, 255)',
      'rgb(173, 44, 53)',
      'rgb(37, 92, 158)',
    ]);
    await page.screenshot({ path: path.join(artifact, 'shell-output-open.png') });
    await page.waitForFunction(() =>
      window.sessionShellFixture.requests.some(
        (request) => request.method === 'background.output.open' && request.knownUpperSeq === '5',
      ),
    );
    await page.evaluate(() => window.sessionShellFixture.fail(true));
    await detail.getByRole('alert').filter({ hasText: '暂时无法读取' }).waitFor();
    assert.equal(await detail.getByText('Shell a 初始输出').count(), 1);
    await page.evaluate(() => window.sessionShellFixture.fail(false));
    await detail.getByRole('alert').waitFor({ state: 'hidden' });
    await detail.getByText('Shell a 初始输出').waitFor();
    await page.evaluate(() => window.sessionShellFixture.failShellOutput(true));
    await detail.getByRole('alert').filter({ hasText: '输出读取失败' }).waitFor();
    assert.equal(await detail.getByText('Shell a 初始输出').count(), 1);
    assert.equal(await history.evaluate((element) => element.scrollTop), historyAtOpen);
    await page.screenshot({ path: path.join(artifact, 'shell-output-error.png') });
    await page.evaluate(() => window.sessionShellFixture.failShellOutput(false));
    await detail.getByRole('alert').waitFor({ state: 'hidden' });
    assert.match((await draft.textContent()) ?? '', /Draft A/);
    assert.equal(await history.evaluate((element) => element.scrollTop), historyAtOpen);
    await page.setViewportSize({ width: 1180, height: 740 });
    await detail.getByText('Listening on http://127.0.0.1:4173').waitFor();
    for (const scroller of await detail
      .locator('.native-shell-command-text, .native-shell-output-viewport')
      .all()) {
      assert.equal(await scroller.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    }
    await page.screenshot({ path: path.join(artifact, 'shell-output-narrow.png') });
    await detail.screenshot({ path: path.join(artifact, 'shell-detail-light.png') });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    assert.deepEqual(await outputColors(), [
      'rgb(118, 217, 158)',
      'rgb(0, 0, 0)',
      'rgb(255, 123, 134)',
      'rgb(143, 187, 255)',
    ]);
    await page.screenshot({ path: path.join(artifact, 'shell-output-dark.png') });
    await page.evaluate(() => window.sessionShellFixture.expandShellOutput());
    await detail.getByText('Shell a 追加输出 40').waitFor();
    assert.match(
      (await outputText.textContent()) ?? '',
      /Output bytes unavailable: 26 \(stdout\)\.\nShell a 追加输出 1/,
    );
    const statusTopBeforeScroll = (await runningStatus.boundingBox())?.y;
    const outputScroll = await detail.locator('.native-shell-output-viewport').evaluate((node) => {
      node.scrollTop = node.scrollHeight;
      return { top: node.scrollTop, horizontalOverflow: node.scrollWidth > node.clientWidth };
    });
    assert.ok(outputScroll.top > 0);
    assert.equal(outputScroll.horizontalOverflow, false);
    assert.equal((await runningStatus.boundingBox())?.y, statusTopBeforeScroll);
    await page.screenshot({ path: path.join(artifact, 'shell-output-long.png') });
    await page.evaluate(() => window.sessionShellFixture.failShellOutput(true));
    const readError = detail.getByRole('alert').filter({ hasText: '输出读取失败' });
    await readError.waitFor();
    assert.ok(await readError.evaluate((node) => node.getBoundingClientRect().y < innerHeight));
    assert.equal(await detail.getByText('Shell a 追加输出 40').count(), 1);
    await page.evaluate(() => {
      window.sessionShellFixture.failShellOutput(false);
      window.sessionShellFixture.completeShell();
    });
    await detail.getByText('已完成', { exact: true }).waitFor();
    await detail.getByText('Shell a 结束输出').waitFor();
    assert.equal(await detail.getByRole('alert').count(), 0);
    await open.waitFor({ state: 'hidden' });
    assert.ok((await outputText.textContent())?.endsWith('Shell a 结束输出\n'));
    await page.screenshot({ path: path.join(artifact, 'shell-output-completed.png') });
    await page.setViewportSize({ width: 1680, height: 980 });
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    await page.waitForFunction(() =>
      document.querySelector('.composer [role="textbox"]')?.textContent?.includes('Draft B'),
    );
    assert.equal(await detail.count(), 0);
    if (await showSummary.isVisible()) await showSummary.click();
    await open.filter({ hasText: /Write-Output '测试 b'/ }).waitFor();
    assert.equal(await listName.textContent(), "Write-Output '测试 b'\nWrite-Error '诊断 b'");
    await page.evaluate(() => window.sessionShellFixture.hold());
    await open.click();
    await detail.waitFor();
    await page.waitForFunction(() => window.sessionShellFixture.pending('shell-output') === 1);
    await page.waitForFunction(() => window.sessionShellFixture.pending('shell-command') === 1);
    await page
      .getByRole('button', { name: "关闭标签页：Write-Output '测试 b'", exact: true })
      .click();
    await detail.waitFor({ state: 'hidden' });
    const closed = await page.evaluate(() => {
      const requests = window.sessionShellFixture.requests;
      return [
        ['background.output.open', 'background.output.close'],
        ['background.shellCommand', 'background.shellCommand.close'],
      ].every(([open, close]) => {
        const opened = requests.filter((request) => request.method === open).at(-1);
        return (
          opened &&
          'readId' in opened &&
          requests.some(
            (request) =>
              request.method === close && 'readId' in request && request.readId === opened.readId,
          )
        );
      });
    });
    assert.equal(closed, true);
    await page.evaluate(() => window.sessionShellFixture.resume());
    assert.equal(await detail.count(), 0);
    assert.deepEqual(
      await page.evaluate(() =>
        window.sessionShellFixture.requests.filter((request) =>
          ['background.stop', 'caller.prepare', 'caller.submit', 'submit'].includes(request.method),
        ),
      ),
      [],
    );
    assert.deepEqual(errors, []);
    report.cases.push({ name: 'shell-details', historyAtOpen, closed, errors });
    await page.close();
  }
  if (pageNavigationOnly)
    report.cases.push(
      ...(await verifyPageNavigation(browser, server.url.toString(), artifact, windowHeaderOnly)),
    );
  if (scheduledLayoutOnly || (pageNavigationOnly && !windowHeaderOnly))
    report.cases.push(
      ...(await verifyScheduledTaskLayout(browser, server.url.toString(), artifact)),
    );
  if (permissionAndForms) {
    report.cases.push(...(await verifyFormControlStyles(browser, server.url.toString(), artifact)));
    report.cases.push(...(await verifySwitchGeometry(browser, server.url.toString(), artifact)));
  }
  if (sidebarOnly || !focused)
    report.cases.push(...(await verifySidebarActions(browser, server.url.toString(), artifact)));
  if (sessionActionsOnly || !focused)
    report.cases.push(await verifySessionRowActions(browser, server.url.toString(), artifact));
  if (auditOnly) {
    report.cases.push(
      ...(await verifyModelCatalogueNavigation(browser, server.url.toString(), artifact)),
    );
    report.cases.push(
      ...(await verifyModelCatalogueNavigation(browser, server.url.toString(), artifact, true)),
    );
    report.cases.push(
      ...(await verifyModelCatalogueNavigation(
        browser,
        server.url.toString(),
        artifact,
        true,
        true,
      )),
    );
    report.cases.push(...(await verifyComposerHandoff(browser, server.url.toString(), artifact)));
  }
  if (menuOnly) {
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [500, 1440]) {
        const page = await browser.newPage({
          viewport: { width, height: 900 },
          colorScheme: theme,
          locale: 'zh-CN',
        });
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.goto(
          `${server.url.toString()}?long-history&manage-sessions&workspace-git&metrics=both${permissionOnly ? '' : '&model-options'}`,
        );
        const permission = page.locator('[data-permission-trigger]');
        await page.waitForFunction(
          () =>
            !document.querySelector<HTMLButtonElement>('[data-permission-trigger]')?.disabled &&
            !!document.querySelector('[data-permission-trigger]'),
        );
        await page.locator('.prompt-editor').fill('');
        assert.equal(
          await page.locator('.prompt-editor').getAttribute('placeholder'),
          '输入新的想法',
        );
        await page.screenshot({ path: path.join(artifact, `${theme}-${width}-input.png`) });
        const model = page.locator('[data-model-trigger]');
        const spacing = await page.evaluate(() => {
          const model = document.querySelector('[data-model-trigger]')!.getBoundingClientRect();
          const ring = document.querySelector('.composer-context-usage')!.getBoundingClientRect();
          return model.left - ring.right;
        });
        const gap = await page
          .locator('.composer-trailing')
          .evaluate((el) => parseFloat(getComputedStyle(el).columnGap));
        assert(
          [2, 8].includes(gap) && Math.abs(spacing - gap) < 0.5,
          `context-to-model gap ${spacing}, expected ${gap} at ${width}`,
        );
        if (!permissionOnly) {
          await model.click();
          const popover = page.locator('.model-effort-popover');
          await popover.waitFor();
          assert.equal(await popover.getAttribute('data-side'), 'top');
          assert.equal(await popover.getAttribute('data-align'), 'center');
          const centered = () =>
            page.waitForFunction(() => {
              const trigger = document
                .querySelector('[data-model-trigger]')!
                .getBoundingClientRect();
              const panel = document
                .querySelector('.model-effort-popover')!
                .getBoundingClientRect();
              const desired = trigger.x + trigger.width / 2 - panel.width / 2;
              return (
                Math.abs(trigger.top - panel.bottom - 6) < 1 &&
                panel.x >= 11 &&
                panel.right <= innerWidth - 11 &&
                (desired < 12 ||
                  desired + panel.width > innerWidth - 12 ||
                  Math.abs(desired - panel.x) < 1)
              );
            });
          await centered();
          await page.evaluate(async () => {
            const panel = document.querySelector('.model-effort-popover')!;
            await Promise.all(
              panel
                .getAnimations({ subtree: true })
                .filter((animation) =>
                  Number.isFinite(animation.effect?.getComputedTiming().endTime),
                )
                .map((animation) => animation.finished.catch(() => {})),
            );
          });
          await page.screenshot({
            path: path.join(artifact, `${theme}-${width}-model-top-center.png`),
          });
          const search = popover.getByRole('combobox');
          const slider = popover.getByRole('slider');
          const rail = popover.locator('.gem-slider');
          const mark = slider.locator('.gem-kite');
          const movingPieces = () =>
            mark.evaluate(
              (svg) =>
                [...svg.querySelectorAll('path')].filter(
                  (p) => getComputedStyle(p).transform !== 'none',
                ).length,
            );
          const current = popover.getByRole('option', { selected: true });
          assert(await search.evaluate((node) => node === document.activeElement));
          assert.equal(await popover.getByRole('group').count(), 4);
          for (const [provider, brand] of [
            ['OpenAI', 'openai'],
            ['ChatGPT / Codex（本机）', 'codex'],
            ['DeepSeek', 'deepseek'],
            ['Ollama', 'ollama'],
          ] as const) {
            const symbol = popover
              .getByRole('group', { name: provider, exact: true })
              .locator(`.provider-symbol-${brand}`);
            assert.deepEqual(
              await symbol.evaluate((node) => [
                node.clientWidth,
                node.clientHeight,
                !!node.querySelector('svg') ||
                  getComputedStyle(node, '::before').maskImage !== 'none',
              ]),
              [14, 14, true],
            );
          }
          assert.equal(await current.textContent(), 'GPT-5.4 mini');
          assert.deepEqual(
            await current.evaluate((node) => {
              const style = getComputedStyle(node);
              return [style.fontSize, style.lineHeight, style.height, style.borderRadius];
            }),
            ['13px', '18px', '28px', '8px'],
          );
          const initial = await popover.boundingBox();
          assert.equal(initial?.width, 276);
          const track = (await rail.boundingBox())!;
          const y = track.y + track.height / 2;
          const thumbCenter = async () => {
            const box = (await slider.boundingBox())!;
            return box.x + box.width / 2;
          };
          const nextFrameCenter = () =>
            slider.evaluate(
              (node) =>
                new Promise<number>((resolve) =>
                  requestAnimationFrame(() => {
                    const box = node.getBoundingClientRect();
                    resolve(box.left + box.width / 2);
                  }),
                ),
            );
          const markBox = (await mark.boundingBox())!;
          assert.equal(markBox.width, 15);
          assert.equal(markBox.height, 15);
          assert.equal(markBox.y + markBox.height / 2, track.y + track.height / 2);
          assert.equal(await mark.evaluate((svg) => getComputedStyle(svg).pointerEvents), 'none');
          const heading = popover.locator('.model-effort-heading');
          const headingBox = (await heading.boundingBox())!;
          assert.equal(await heading.locator('svg + span').textContent(), '思考程度');
          assert.equal((await heading.locator('svg').boundingBox())!.width, 14);
          assert.equal(headingBox.x, track.x);
          assert.equal(headingBox.width, track.width);
          assert(headingBox.y + headingBox.height <= track.y);
          const effort = heading.locator('.effort-value');
          const glints = rail.locator('.gem-glints');
          assert.equal(await glints.locator('i').count(), 42);
          const starAnimations = () =>
            glints.evaluate((layer) => layer.getAnimations({ subtree: true }).length);
          assert.equal(await starAnimations(), 14);
          const durations = () =>
            glints.evaluate((layer) =>
              layer
                .firstElementChild!.getAnimations()
                .map((animation) => animation.effect!.getTiming().duration),
            );
          const readColor = (node: Element) => getComputedStyle(node).color;
          const summary = model.locator('.model-effort-summary');
          const muted = await popover.locator('.model-group-heading').first().evaluate(readColor);
          const checkEffort = async (label: string) => {
            assert.equal(await slider.getAttribute('aria-valuetext'), label);
            const atEnd =
              (await slider.getAttribute('aria-valuenow')) ===
              (await slider.getAttribute('aria-valuemax'));
            assert.equal(await rail.getAttribute('data-maximum'), String(atEnd));
            assert.equal(await effort.textContent(), label);
            const color = await effort.evaluate(readColor);
            assert.equal(await heading.locator('svg').evaluate(readColor), color);
            assert.notEqual(color, muted);
            assert.equal(await summary.textContent(), label);
            assert.equal(await summary.evaluate(readColor), muted);
            assert(await effort.evaluate((node) => node.scrollWidth <= node.clientWidth));
            const valueBox = (await effort.boundingBox())!;
            assert.equal(valueBox.x + valueBox.width, track.x + track.width);
            assert.equal(valueBox.y, headingBox.y);
            assert.deepEqual(await heading.boundingBox(), headingBox);
            assert.deepEqual(await rail.boundingBox(), track);
          };
          const notice = '仅显示当前对话可用的模型';
          const info = popover.getByRole('button', { name: notice, exact: true });
          const tooltip = page.getByRole('tooltip', { name: notice, exact: true });
          const infoBox = await info.boundingBox();
          assert(infoBox);
          assert.equal(
            await info.locator('svg').evaluate((icon) => icon.getBoundingClientRect().width),
            14,
          );
          assert.equal(await tooltip.count(), 0);
          await info.hover();
          await tooltip.waitFor();
          await page.screenshot({ path: path.join(artifact, `${theme}-${width}-model-hint.png`) });
          await search.hover();
          await tooltip.waitFor({ state: 'hidden' });
          await search.press('Tab');
          await tooltip.waitFor();
          assert(await info.evaluate((node) => node === document.activeElement));
          await page.keyboard.press('Shift+Tab');
          await tooltip.waitFor({ state: 'hidden' });
          assert(await search.evaluate((node) => node === document.activeElement));
          await search.fill('missing');
          await popover.getByText('没有匹配的模型').waitFor();
          const clearBox = await popover.getByRole('button', { name: '清空筛选' }).boundingBox();
          assert(clearBox && clearBox.x + clearBox.width <= infoBox.x);
          assert.deepEqual(await info.boundingBox(), infoBox);
          assert.deepEqual(await popover.boundingBox(), initial);
          await checkEffort('中');
          await search.fill('代码补全');
          const ids = popover.getByRole('option').locator('small');
          assert.equal(await ids.count(), 2);
          assert(
            await ids.evaluateAll((nodes) =>
              nodes.every((node) => node.scrollWidth <= node.clientWidth),
            ),
          );
          assert.deepEqual(await popover.boundingBox(), initial);
          await search.press('Escape');
          assert.equal(await search.inputValue(), '');
          await search.press('ArrowUp');
          await search.press('ArrowUp');
          const active = await search.getAttribute('aria-activedescendant');
          assert(active);
          assert.equal(await page.locator(`[id="${active}"]`).textContent(), 'Local 8');
          assert(
            await current.evaluate(
              (node) => node.closest('[data-slot="scroll-area-viewport"]')!.scrollTop > 0,
            ),
          );
          assert.deepEqual(await popover.boundingBox(), initial);
          await search.fill('DeepSeek extended');
          assert.equal(await popover.getByRole('option').count(), 1);
          await popover.getByRole('option').click();
          assert.equal(await slider.getAttribute('aria-valuemax'), '1');
          assert.equal(await current.textContent(), '代码审查');
          const lastTick = rail.locator('.gem-ticks i').last();
          const tickOpacity = () => lastTick.evaluate((node) => getComputedStyle(node).opacity);
          const unfilled = await tickOpacity();
          const midpoint = track.x + track.width / 2;
          await page.mouse.move((await thumbCenter()) + 6, y);
          await page.mouse.down();
          await page.mouse.move(midpoint + 16, y);
          assert(Math.abs((await nextFrameCenter()) - midpoint - 10) < 1);
          await checkEffort('高');
          assert.equal(await tickOpacity(), unfilled);
          await page.mouse.up();
          await search.press('Escape');
          for (const name of ['DeepSeek V4 Pro', 'Qwen3 8B', 'Qwen3 Coder 30B']) {
            await popover.getByRole('option').filter({ hasText: name }).click();
            assert.equal(await current.textContent(), name);
            assert.equal(await slider.getAttribute('aria-valuemax'), '5');
            await checkEffort('高');
          }
          await slider.press('End');
          await checkEffort('Ultar');
          const purple = await effort.evaluate(readColor);
          await search.focus();
          await popover.screenshot({
            animations: 'disabled',
            path: path.join(artifact, `${theme}-${width}-qwen-effort.png`),
          });
          await popover.getByRole('option', { name: '选择模型 gpt-5.4', exact: true }).click();
          assert.equal(await slider.getAttribute('aria-valuemax'), '4');
          await checkEffort('Max');
          assert.equal(await effort.evaluate(readColor), purple);
          await search.focus();
          await popover.screenshot({
            animations: 'disabled',
            path: path.join(artifact, `${theme}-${width}-max-purple.png`),
          });
          await slider.press('ArrowLeft');
          await checkEffort('极高');
          assert.notEqual(await effort.evaluate(readColor), purple);
          await popover.getByRole('option', { name: '选择模型 model-a' }).click();
          assert.equal(await slider.getAttribute('aria-valuemax'), '5');
          assert.deepEqual(await rail.boundingBox(), track);
          await page.mouse.move(track.x + 2, track.y + track.height / 2);
          await page.mouse.down();
          await checkEffort('轻度');
          assert.deepEqual(await durations(), [3500, 10500]);
          await rail.screenshot({
            animations: 'disabled',
            path: path.join(artifact, `${theme}-${width}-kite-pressed.png`),
          });
          assert.equal(await movingPieces(), 4);
          const levels = ['中', '高', '极高', 'Max', 'Ultar'];
          for (const [index, label] of levels.entries()) {
            const x = track.x + 2 + ((track.width - 4) * (index + 1)) / levels.length;
            await page.mouse.move(x, track.y + track.height / 2, { steps: 3 });
            await checkEffort(label);
          }
          await page.mouse.up();
          await page.mouse.move(track.x, track.y - 30);
          await checkEffort('Ultar');
          assert.deepEqual(await durations(), [1400, 4200]);
          assert.equal(await effort.evaluate(readColor), purple);
          await rail.locator('.gem-release').waitFor({ state: 'detached' });
          assert.equal(await movingPieces(), 0);
          assert.deepEqual(await rail.boundingBox(), track);
          await popover.screenshot({
            path: path.join(artifact, `${theme}-${width}-glass-purple.png`),
          });
          await slider.press('ArrowLeft');
          await checkEffort('Max');
          assert.notEqual(await effort.evaluate(readColor), purple);
          await search.focus();
          await popover.screenshot({
            animations: 'disabled',
            path: path.join(artifact, `${theme}-${width}-glass-blue.png`),
          });
          const thumb = (await slider.boundingBox())!;
          const paint = (await glints.boundingBox())!;
          assert.equal(thumb.height, 26);
          assert.equal(paint.height, 24);
          assert.equal(paint.y, thumb.y + 1);
          await slider.hover();
          await rail.screenshot({
            animations: 'disabled',
            path: path.join(artifact, `${theme}-${width}-glass-hover.png`),
          });
          assert.deepEqual(await rail.boundingBox(), track);
          await page.mouse.move(track.x, track.y - 30);
          await slider.press('Home');
          await search.focus();
          await popover.screenshot({
            path: path.join(artifact, `${theme}-${width}-glass-low.png`),
          });
          await slider.press('ArrowRight');
          await checkEffort('中');
          const start = await thumbCenter();
          const halfStep = (track.width - thumb.width) / levels.length / 2;
          await page.mouse.move(start, y);
          await page.mouse.down();
          // Move within one interval, cross the midpoint, then reverse before releasing.
          assert.doesNotMatch(
            await rail.evaluate((node) => getComputedStyle(node).transitionProperty),
            /--gem-position/,
          );
          for (const dx of [3, 12, 20, 24, halfStep * 2 - 3, halfStep * 2 + 3, 16]) {
            await page.mouse.move(start + dx, y);
            const tick = dx < halfStep ? 0 : halfStep * 2;
            const expected = Math.abs(dx - tick) <= 4 ? tick : dx;
            assert(Math.abs((await nextFrameCenter()) - start - expected) < 1, `drag by ${dx}px`);
            await checkEffort(dx < halfStep ? '中' : '高');
          }
          await page.mouse.up();
          await rail.locator('.gem-release').waitFor({ state: 'detached' });
          assert(Math.abs((await thumbCenter()) - start) < 1);
          await checkEffort('中');
          await page.emulateMedia({ reducedMotion: 'reduce' });
          assert.deepEqual(await durations(), []);
          assert.equal(await starAnimations(), 0);
          await slider.hover();
          await page.mouse.down();
          assert.equal(await movingPieces(), 0);
          await page.mouse.move(start + 12, y);
          assert(Math.abs((await thumbCenter()) - start - 12) < 1);
          await page.mouse.up();
          assert(Math.abs((await thumbCenter()) - start) < 1);
          assert.equal(await rail.locator('.gem-release').count(), 0);
          await checkEffort('中');
          await page.emulateMedia({ reducedMotion: 'no-preference' });
          await slider.press('Home');
          await page.keyboard.press('Escape');
          await popover.waitFor({ state: 'hidden' });
          assert.equal(await summary.textContent(), '轻度');
          assert.equal(await summary.evaluate(readColor), muted);
          if (width === 1440) {
            await page.locator('.composer-trailing').screenshot({
              path: path.join(artifact, `${theme}-effort-summary.png`),
            });
          }

          const draft = page.locator('.prompt-editor');
          const icon = model.locator('.pill-select-leading svg');
          const question = page.locator('.question-interaction');
          const switchComposer = async (compact: boolean) => {
            const text = await draft.inputValue();
            const frames = await page.evaluate(async (compact) => {
              const button = document.querySelector('[data-model-trigger]')!;
              const panel = document.querySelector('.model-effort-popover')!;
              window.sessionShellFixture.setQuestion(compact);
              const frames = [];
              for (let frame = 0; frame < 12; frame++) {
                await new Promise(requestAnimationFrame);
                const { x, y } = panel.getBoundingClientRect();
                frames.push({
                  x,
                  y,
                  visible:
                    button.checkVisibility() && panel.checkVisibility({ visibilityProperty: true }),
                });
              }
              return frames;
            }, compact);
            assert(
              frames.every(({ visible, x, y }) => visible && x >= 11 && y > 100),
              `model menu stays above the composer throughout the transition: ${JSON.stringify(frames)}`,
            );
            await question.waitFor({ state: compact ? 'visible' : 'detached' });
            await centered();
            assert.equal(await icon.isVisible(), compact);
            assert.equal(await model.locator('.pill-select-label').isVisible(), !compact);
            assert.equal(await model.locator('.pill-select-chevron').isVisible(), !compact);
            assert.equal(await draft.inputValue(), text);
          };
          await draft.fill('保留草稿');
          assert(await icon.isHidden());
          await model.click();
          await search.fill('GPT');
          await centered();
          await switchComposer(true);
          assert.equal((await icon.boundingBox())!.width, 16);
          assert.match((await model.getAttribute('aria-label'))!, /GPT-5\.4 mini.*轻度/);
          assert.equal(await search.inputValue(), 'GPT');
          assert(await search.evaluate((node) => node === document.activeElement));
          assert.equal(await slider.getAttribute('aria-valuetext'), '轻度');
          const lowColor = await effort.evaluate(readColor);
          assert.equal(await icon.evaluate(readColor), lowColor);
          await search.press('Escape');
          await search.press('Escape');
          await popover.waitFor({ state: 'hidden' });
          const compact = (await model.boundingBox())!;
          const left = (await permission.boundingBox())!;
          const right = (await page.locator('.composer-action').boundingBox())!;
          assert.equal(compact.width, compact.height);
          assert(left.x + left.width <= compact.x && compact.x + compact.width <= right.x);
          const center = compact.y + compact.height / 2;
          assert.equal(center, right.y + right.height / 2);
          // Check the main star itself, since the small sparkle offsets the combined outline.
          for (const item of [draft, permission.locator('svg'), icon.locator('path').first()]) {
            const box = (await item.boundingBox())!;
            assert.equal(box.y + box.height / 2, center);
          }
          await draft.fill('');
          await draft.click();
          await page.locator('.composer-action.stop-action').waitFor();
          assert.deepEqual(await model.boundingBox(), compact);
          assert.equal(await icon.evaluate(readColor), lowColor);
          assert(
            await draft.evaluate((node) => node.scrollHeight <= node.clientHeight),
            'the compact composer placeholder fits on one line',
          );
          await page.locator('.bottom-controls').screenshot({
            path: path.join(artifact, `${theme}-${width}-question.png`),
          });
          await model.click();
          await search.waitFor();
          await centered();
          await slider.press('End');
          assert.equal(await effort.textContent(), 'Ultar');
          assert.equal(await icon.evaluate(readColor), purple);
          await slider.press('ArrowLeft');
          assert.equal(await effort.textContent(), 'Max');
          assert.equal(await icon.evaluate(readColor), await effort.evaluate(readColor));
          assert.notEqual(await icon.evaluate(readColor), purple);
          await popover.getByRole('option', { name: '选择模型 gpt-5.4', exact: true }).click();
          await slider.press('End');
          assert.equal(await effort.textContent(), 'Max');
          assert.equal(await effort.evaluate(readColor), purple);
          assert.equal(await icon.evaluate(readColor), purple);
          await search.focus();
          await page.screenshot({
            animations: 'disabled',
            path: path.join(artifact, `${theme}-${width}-question-menu.png`),
          });
          await search.press('Escape');
          await popover.waitFor({ state: 'hidden' });
          await model.hover();
          assert.equal(await icon.evaluate(readColor), purple);
          await model.click();
          await search.waitFor();
          await centered();
          await switchComposer(false);
          assert.equal(await current.textContent(), 'GPT-5.4');
          assert.equal(await summary.textContent(), 'Max');
          assert.equal(await summary.evaluate(readColor), muted);
          await page.keyboard.press('Escape');
          await popover.waitFor({ state: 'hidden' });
        }
        await permission.click();
        await page.getByRole('menu').waitFor();
        assert.equal(await page.getByRole('menuitemradio').count(), 3);
        assert.equal(
          await page.getByRole('menuitem', { name: /当前会话授权|Current session grants/ }).count(),
          0,
        );
        await page.screenshot({
          path: path.join(artifact, `${theme}-${width}-permission-open.png`),
        });
        await page.keyboard.press('Escape');
        await page.getByRole('menu').waitFor({ state: 'hidden' });
        const popoverRefreshFrames = [];
        for (const overlay of permissionSwitchOnly ? [] : ['permission', 'model', 'attachment']) {
          const trigger =
            overlay === 'permission'
              ? '[data-permission-trigger]'
              : overlay === 'model'
                ? '[data-model-trigger]'
                : '.composer-attach';
          const selector =
            overlay === 'permission'
              ? '.permission-menu'
              : overlay === 'model'
                ? '.model-effort-popover'
                : '.composer-attach-menu';
          await page.locator(trigger).click();
          await page.locator(selector).waitFor({ state: 'visible' });
          await page.evaluate(
            (selector) => Reflect.set(window, 'retainedOverlay', document.querySelector(selector)),
            selector,
          );
          for (let cycle = 0; cycle < 3; cycle++) {
            for (const pending of [true, false]) {
              await page.evaluate(
                (pending) => window.sessionShellFixture.refresh(pending),
                pending,
              );
              const frames = await page.evaluate(async (selector) => {
                const frames = [];
                for (let frame = 0; frame < 6; frame++) {
                  await new Promise(requestAnimationFrame);
                  const panel = document.querySelector(selector);
                  frames.push({
                    same: panel === Reflect.get(window, 'retainedOverlay'),
                    visible: !!panel && getComputedStyle(panel).visibility === 'visible',
                  });
                }
                return frames;
              }, selector);
              assert(
                frames.every((frame) => frame.same && frame.visible),
                `${overlay}: read refresh retains open panel`,
              );
              popoverRefreshFrames.push({ overlay, cycle, pending, frames });
            }
          }
          await page.screenshot({
            path: path.join(artifact, `${theme}-${width}-${overlay}-refresh-retained.png`),
          });
          await page.keyboard.press('Escape');
          await page.locator(selector).waitFor({ state: 'hidden' });
        }
        const editor = page.locator('.prompt-editor');
        await editor.fill('权限切换草稿 雪🙂');
        await page.locator('.conversation-viewport').evaluate(async (viewport) => {
          viewport.scrollTop = Math.floor((viewport.scrollHeight - viewport.clientHeight) / 2);
          await new Promise(requestAnimationFrame);
        });
        await page.locator('.composer-context-usage[aria-label*="2.1%"]').waitFor();
        if (width === 1440) {
          await page.locator('.summary-context-meter meter').waitFor({ state: 'visible' });
          const changes = page.locator('.summary-change-row');
          await changes.getByText('branch-a', { exact: true }).waitFor();
          assert.equal(await changes.textContent(), 'branch-a');
          await page.locator('[data-kind="mcpTools"] summary').click();
          await page.getByText('fixture-tool', { exact: true }).waitFor({ state: 'visible' });
        }
        const beforePermission = await editor.evaluate((node) => {
          const style = getComputedStyle(node);
          const original = node;
          const viewport = document.querySelector('.conversation-viewport')!;
          const trigger = document.querySelector('[data-permission-trigger]')!;
          const summary = document.querySelector('.session-summary-overview');
          const meter = document.querySelector('.summary-context-meter meter');
          const details = document.querySelector<HTMLDetailsElement>(
            '[data-kind="mcpTools"] details',
          );
          const sessionRow = document.querySelector('.session-row');
          const ring = document.querySelector('.composer-context-usage');
          const model = document.querySelector('[data-model-trigger]');
          const painted = { checkOpacity: true, checkVisibilityCSS: true };
          const unrelatedReads: string[] = [];
          const fixture = window.sessionShellFixture;
          const request = fixture.bridge.request;
          let release!: (success: boolean) => void;
          let confirm: ((accepted: boolean) => void) | undefined;
          let projectedMode: 'auto' | 'accept_edits' | 'full' = 'auto';
          let projectedRevision = 0;
          let observation: number | undefined;
          let attempts = 0;
          let modeRefreshing = false;
          let submission: NativeState['permissionSubmissions'][number] | undefined;
          Object.assign(fixture.bridge, {
            confirmFullPermission: () =>
              new Promise<boolean>((resolve) => {
                confirm = resolve;
              }),
            cancelFullPermissionConfirmation: () => confirm?.(false),
          });
          fixture.bridge.request = async (input) => {
            if (input.method === 'permission.mode') {
              observation = input.observationId;
              const commandId = `mode-${++attempts}`;
              const original = {
                kind: 'permission.mode' as const,
                sessionId: 'a',
                rootSessionId: 'a',
                workspaceId: 'w',
                observationId: observation,
                intent: {
                  expectedStoreId: 'store',
                  commandId,
                  mode: input.mode,
                  makeDefault: false,
                  ifRevision: String(projectedRevision),
                  ifDefaultRevision: '1',
                },
              };
              submission = { ...original, phase: 'submitting' };
              const result = new Promise<boolean>((resolve) => {
                release = resolve;
              });
              fixture.notifyPermissions();
              if (!(await result)) {
                submission = { ...original, phase: 'failed', error: 'host_control_conflict' };
                modeRefreshing = true;
                fixture.notifyPermissions();
                throw Error('host_control_conflict');
              }
              const receipt = {
                commandId,
                kind: 'permission.mode',
                state: 'applied',
                receipt: {
                  status: 'applied',
                  mode: input.mode,
                  makeDefault: false,
                  revision: String(projectedRevision + 1),
                  defaultRevision: '1',
                },
              } as const;
              projectedMode = receipt.receipt.mode;
              projectedRevision = Number(receipt.receipt.revision);
              observation = observation! + 1;
              submission = { ...original, phase: 'applied', receipt };
              fixture.notifyPermissions();
              return receipt;
            }
            if (
              [
                'select',
                'directory',
                'messages',
                'toolMessages.contextUsage',
                'background.open',
              ].includes(input.method)
            )
              unrelatedReads.push(input.method);
            const result = await request(input);
            if (
              input.method === 'state' &&
              result &&
              'generation' in result &&
              result.selection?.session.id === 'a' &&
              result.selection.permissions
            ) {
              const facts = result.selection.permissions;
              return {
                ...result,
                permissionSubmissions: submission ? [submission] : [],
                selection: {
                  ...result.selection,
                  permissionModeRefreshing: modeRefreshing,
                  permissions: {
                    ...facts,
                    observationId: observation ?? facts.observationId,
                    mode: {
                      ...facts.mode,
                      mode: projectedMode,
                      revision: String(projectedRevision),
                    },
                  },
                },
              };
            }
            return result;
          };
          const frames: ReturnType<Window['permissionSwitch']['sample']>[] = [];
          let frameRequest: number;
          function traceFrame() {
            frames.push(window.permissionSwitch.sample());
            frameRequest = requestAnimationFrame(traceFrame);
          }
          window.permissionSwitch = {
            release: (success) => release(success),
            readback: () => {
              if (
                submission?.receipt?.kind === 'permission.mode' &&
                submission.receipt.state === 'applied'
              ) {
                projectedMode = submission.receipt.receipt.mode;
                projectedRevision = Number(submission.receipt.receipt.revision);
              }
              observation = observation! + 1;
              modeRefreshing = false;
              fixture.notifyPermissions();
            },
            advancePermissionRevision: () => {
              projectedRevision++;
              observation = observation! + 1;
            },
            awaitingConfirmation: () => !!confirm,
            confirm: (accepted) => {
              const complete = confirm;
              confirm = undefined;
              complete?.(accepted);
            },
            finishTrace: () => {
              cancelAnimationFrame(frameRequest);
              return frames;
            },
            sample: () => {
              const current = document.querySelector<HTMLTextAreaElement>('.prompt-editor')!;
              const button = document.querySelector<HTMLButtonElement>(
                '[data-permission-trigger]',
              )!;
              const style = getComputedStyle(current);
              return {
                label: button.textContent,
                busy: button.getAttribute('aria-busy') === 'true',
                locked: button.disabled || button.getAttribute('aria-disabled') === 'true',
                attempts,
                same:
                  current === original &&
                  viewport === document.querySelector('.conversation-viewport') &&
                  trigger === button &&
                  model === document.querySelector('[data-model-trigger]') &&
                  sessionRow === document.querySelector('.session-row') &&
                  summary === document.querySelector('.session-summary-overview') &&
                  meter === document.querySelector('.summary-context-meter meter') &&
                  details === document.querySelector('[data-kind="mcpTools"] details') &&
                  ring === document.querySelector('.composer-context-usage'),
                focused: button === document.activeElement,
                permissionVisible: button.checkVisibility(painted),
                summary: summary?.textContent ?? null,
                summaryExpanded: details?.open ?? null,
                summaryVisible: summary?.checkVisibility(painted) ?? false,
                ring: ring?.getAttribute('aria-label') ?? null,
                unrelatedReads,
                opacity: style.opacity,
                color: style.color,
                visible: style.visibility,
                disabled: current.disabled || current.readOnly,
                value: current.value,
                scroll: viewport.scrollTop,
                messages: viewport.querySelectorAll('[data-message-id]').length,
                draftWarning: [...document.querySelectorAll('[role="status"]')].some((notice) =>
                  notice.textContent?.includes('草稿尚未确认'),
                ),
                buttonOpacities: [...document.querySelectorAll('.composer button')].map(
                  (button) => getComputedStyle(button).opacity,
                ),
              };
            },
          };
          frameRequest = requestAnimationFrame(traceFrame);
          return {
            opacity: style.opacity,
            color: style.color,
            permissionVisible: trigger.checkVisibility(painted),
            scroll: viewport.scrollTop,
            messages: viewport.querySelectorAll('[data-message-id]').length,
            summary: summary?.textContent ?? null,
            summaryExpanded: details?.open ?? null,
            summaryVisible: summary?.checkVisibility(painted) ?? false,
            ring: ring?.getAttribute('aria-label') ?? null,
          };
        });
        assert(beforePermission.permissionVisible);
        assert(beforePermission.scroll > 0);
        if (width === 1440) {
          assert(beforePermission.summaryVisible);
          assert(beforePermission.summary?.includes('上下文'));
          assert(beforePermission.summary?.includes('变更'));
          assert.equal(beforePermission.summaryExpanded, true);
          assert(beforePermission.ring?.includes('2.1%'));
        }
        const permissionFrames: ReturnType<Window['permissionSwitch']['sample']>[] = [];
        async function checkPermission(
          label: string,
          busy: boolean,
          locked: boolean,
          disabled: boolean,
          attempts: number,
          allowedReads: readonly string[] = [],
        ) {
          const expected = { label, busy, locked, disabled, attempts };
          await page.waitForFunction((expected) => {
            const frame = window.permissionSwitch.sample();
            return (
              frame.label === expected.label &&
              frame.busy === expected.busy &&
              frame.locked === expected.locked &&
              frame.disabled === expected.disabled &&
              frame.attempts === expected.attempts
            );
          }, expected);
          const frames = await page.evaluate(async () => {
            const samples = [];
            for (let index = 0; index < 18; index++) {
              await new Promise(requestAnimationFrame);
              samples.push(window.permissionSwitch.sample());
            }
            return samples;
          });
          for (const { buttonOpacities, focused: _focused, unrelatedReads, ...frame } of frames) {
            assert(buttonOpacities.length > 0);
            assert(buttonOpacities.every((opacity) => opacity === '1'));
            assert(unrelatedReads.every((read) => allowedReads.includes(read)));
            assert.deepEqual(frame, {
              ...expected,
              ...beforePermission,
              same: true,
              visible: 'visible',
              value: '权限切换草稿 雪🙂',
              draftWarning: false,
            });
          }
          permissionFrames.push(...frames);
        }
        await permission.click();
        await page.getByRole('menuitemradio', { name: /工作区内修改/ }).click();
        await permission.and(page.locator('[aria-busy="true"]')).waitFor();
        assert.equal(
          await editor.isEditable(),
          true,
          'permission switching keeps the draft editable',
        );
        await checkPermission('工作区内修改', true, true, false, 1);
        await page.screenshot({
          path: path.join(artifact, `${theme}-${width}-permission-pending.png`),
        });
        assert.equal(await page.evaluate(() => window.permissionSwitch.sample().focused), true);
        await page.keyboard.press('Enter');
        assert.equal(await page.getByRole('menu').count(), 0);
        assert.equal(await page.evaluate(() => window.permissionSwitch.sample().attempts), 1);
        await page.evaluate(() => window.permissionSwitch.release(true));
        await checkPermission('工作区内修改', false, false, false, 1);
        assert.equal(await page.evaluate(() => window.permissionSwitch.sample().focused), true);

        await permission.click();
        await page.getByRole('menuitemradio', { name: /完全访问/ }).click();
        await page.waitForFunction(() => window.permissionSwitch.awaitingConfirmation());
        await checkPermission('工作区内修改', true, true, false, 1);
        await page.evaluate(() => window.permissionSwitch.confirm(false));
        await checkPermission('工作区内修改', false, false, false, 1);

        await permission.click();
        await page.getByRole('menuitemradio', { name: /完全访问/ }).click();
        await page.waitForFunction(() => window.permissionSwitch.awaitingConfirmation());
        await page.evaluate(() => window.permissionSwitch.confirm(true));
        await checkPermission('完全访问', true, true, false, 2);
        await page.evaluate(() => window.permissionSwitch.release(false));
        await checkPermission('工作区内修改', true, true, false, 2);
        await page
          .getByText('权限已在其他位置更新，请按最新模式重新选择。', { exact: true })
          .waitFor();
        await page.screenshot({
          path: path.join(artifact, `${theme}-${width}-permission-failed.png`),
        });
        await page.evaluate(() => window.permissionSwitch.readback());
        await checkPermission('工作区内修改', false, false, false, 2);
        await permission.click();
        await page.getByRole('menuitemradio', { name: /工作区内修改/ }).click();
        await checkPermission('工作区内修改', false, false, false, 2);
        await permission.click();
        await page.getByRole('menuitemradio', { name: /自动审批/ }).click();
        await checkPermission('自动审批', true, true, false, 3);
        await page.evaluate(() => window.permissionSwitch.release(true));
        await checkPermission('自动审批', false, false, false, 3);
        const transitionFrames = await page.evaluate(() => window.permissionSwitch.finishTrace());
        assert(transitionFrames.length >= permissionFrames.length);
        for (const frame of transitionFrames) {
          assert(frame.same && !frame.disabled && frame.visible === 'visible');
          assert(frame.permissionVisible, 'the permission button remains painted');
          assert(frame.label && ['工作区内修改', '自动审批', '完全访问'].includes(frame.label));
          assert.equal(frame.summary, beforePermission.summary);
          assert.equal(frame.summaryExpanded, beforePermission.summaryExpanded);
          assert.equal(frame.summaryVisible, beforePermission.summaryVisible);
          assert.equal(frame.ring, beforePermission.ring);
          assert.equal(frame.scroll, beforePermission.scroll);
          assert.equal(frame.messages, beforePermission.messages);
          assert.equal(frame.value, '权限切换草稿 雪🙂');
          assert.deepEqual(frame.unrelatedReads, []);
        }
        if (permissionSwitchOnly) {
          const checkMode = (label: string, busy: boolean, attempts: number) =>
            checkPermission(label, busy, busy, false, attempts, ['messages', 'background.open']);
          const refreshPermission = async (label: string, attempts: number) => {
            await page.evaluate(() => window.sessionShellFixture.refresh(true));
            await page.locator('.composer[data-session-loading]').waitFor();
            await checkMode(label, false, attempts);
          };
          // A View refresh leaves the current mode visible and opens the menu without a busy state.
          await refreshPermission('自动审批', 3);
          await permission.click({ timeout: 2000 });
          await page.getByRole('menuitemradio', { name: /工作区内修改/ }).click();
          await checkMode('工作区内修改', true, 3);
          await page.evaluate(() => window.sessionShellFixture.refresh(false));
          await checkMode('工作区内修改', true, 4);
          await page.evaluate(() => window.permissionSwitch.release(true));
          await checkMode('工作区内修改', false, 4);

          await refreshPermission('工作区内修改', 4);
          await permission.click({ timeout: 2000 });
          await page.getByRole('menuitemradio', { name: /自动审批/ }).click();
          await checkMode('自动审批', true, 4);
          await page.evaluate(() => {
            window.permissionSwitch.advancePermissionRevision();
            window.sessionShellFixture.refresh(false);
          });
          await checkMode('工作区内修改', false, 4);
          await page.getByText('权限状态已变化，请按最新模式重新选择。', { exact: true }).waitFor();
        }
        await editor.fill('');
        await page.locator('.composer-context-usage').hover();
        await page.getByRole('tooltip').waitFor();
        assert.equal(
          await page.getByRole('tooltip').locator('.composer-context-section').count(),
          2,
        );
        assert((await page.getByRole('tooltip').textContent())?.includes('缓存命中率'));
        assert((await page.getByRole('tooltip').textContent())?.includes('上下文占用'));
        assert.equal(await page.getByRole('tooltip').locator('.composer-context-meter').count(), 1);
        await page.screenshot({ path: path.join(artifact, `${theme}-${width}-context-hover.png`) });
        await page.mouse.move(Math.floor(width / 2), 400, { steps: 10 });
        await page.getByRole('tooltip').waitFor({ state: 'hidden' });
        assert.equal(await page.locator('.prompt-editor').inputValue(), '');
        assert.deepEqual(errors, []);
        report.cases.push({
          theme,
          width,
          menu: 'three modes only',
          modelGap: spacing,
          modelAlign: 'top-center',
          permissionFrames,
          transitionFrames,
          popoverRefreshFrames,
          errors,
        });
        await page.close();
      }
    }
  }
  if (layoutOnly) {
    report.cases.push(
      ...(await verifyColdSessionToolbarWidth(browser, server.url.toString(), artifact)),
    );
  }
  if (composerOnly) {
    report.cases.push(...(await verifyComposerHandoff(browser, server.url.toString(), artifact)));
  }
  if (modelsOnly) {
    report.cases.push(
      ...(await verifyModelCatalogueNavigation(browser, server.url.toString(), artifact)),
    );
  }
  if (navigationOnly) {
    report.cases.push(
      ...(await verifyWorktreeNavigation(browser, server.url.toString(), artifact)),
    );
  }
  if (worktreeOnly) {
    report.cases.push(...(await verifyWorktreeIndicator(browser, server.url.toString(), artifact)));
  }
  if (!focused)
    report.cases.push(
      ...(await verifyFormControlStyles(browser, server.url.toString(), artifact)),
      ...(await verifySwitchGeometry(browser, server.url.toString(), artifact)),
      ...(await verifySessionShellGeometry(browser, server.url.toString(), artifact)),
      ...(await verifyColdSessionToolbarWidth(browser, server.url.toString(), artifact)),
    );
  if (pluginSettingsOnly || !focused)
    report.cases.push(
      ...(await verifyMcpSettingsProduct(browser, server.url.toString(), artifact)),
      ...(await verifyMcpFailureFeedback(browser, server.url.toString(), artifact)),
      ...(await verifyMcpCustomForms(browser, server.url.toString(), artifact)),
      ...(await verifySettingsGeometry(browser, server.url.toString(), artifact)),
    );
  for (const theme of focused ? [] : (['light', 'dark'] as const)) {
    const page = await browser.newPage({
      // This segment exercises the docked environment controls; narrow layouts are covered above.
      viewport: { width: 1920, height: 1000 },
      colorScheme: theme,
      reducedMotion: 'no-preference',
      locale: 'zh-CN',
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(server.url.toString());
    const ready = async (id: string) =>
      page.waitForFunction(
        (id) =>
          document.querySelector('.breadcrumb strong')?.textContent ===
            `Session ${id.toUpperCase()}` &&
          document
            .querySelector('[data-model-trigger]')
            ?.textContent?.includes(`Model ${id.toUpperCase()}`) &&
          !document.querySelector<HTMLButtonElement>('[data-permission-trigger]')?.disabled &&
          !document.querySelector<HTMLButtonElement>('[data-model-trigger]')?.disabled,
        id,
      );
    const click = async (id: string) =>
      page.getByRole('button', { name: `Session ${id.toUpperCase()}`, exact: true }).click();
    const select = async (id: string) =>
      page
        .getByRole('button', {
          name: `Session ${id.toUpperCase()}`,
          exact: true,
          includeHidden: true,
        })
        .evaluate((node) => (node as HTMLButtonElement).click());
    await click('a');
    await ready('a');
    await page.evaluate(() => {
      const selectors: Record<Control, string> = {
        title: '.breadcrumb strong',
        editor: '.composer [role="textbox"]',
        permission: '[data-permission-trigger]',
        model: '[data-model-trigger]',
        rate: '.composer-context-usage',
        action: '.composer-actions button',
        attach: '.composer-attach',
        environment: '.environment-information',
        environmentStop: '.background-execution-stop',
        sidebar: '.desktop-sidebar-toggle button',
      };
      const originals = new Map<Control, Element | null>();
      for (const [name, selector] of Object.entries(selectors))
        originals.set(name as Control, document.querySelector(selector));
      window.resetShellIdentity = () => {
        for (const [name, selector] of Object.entries(selectors))
          originals.set(name as Control, document.querySelector(selector));
      };
      window.captureShell = () =>
        Object.fromEntries(
          Object.entries(selectors).map(([name, selector]) => {
            const node = document.querySelector<HTMLElement>(selector),
              style = node && getComputedStyle(node),
              rect = node?.getBoundingClientRect();
            return [
              name,
              {
                present: !!node,
                text: node?.textContent ?? '',
                label: node?.getAttribute('aria-label') ?? '',
                opacity: style?.opacity ?? '',
                color: style?.color ?? '',
                background: style?.backgroundColor ?? '',
                disabled: node?.matches(':disabled') ?? false,
                readOnly: node?.getAttribute('contenteditable') === 'false',
                rect: rect ? [rect.x, rect.y, rect.width, rect.height] : [],
                same: node === originals.get(name as Control),
              },
            ];
          }),
        ) as Snapshot;
    });
    const take = () => page.evaluate(() => window.captureShell());
    const settle = () => page.waitForTimeout(180);
    const capture = () =>
      page.evaluate(async () => {
        const frames: Snapshot[] = [];
        for (let i = 0; i < 12; i++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          frames.push(window.captureShell());
        }
        return frames;
      });
    const stable = (frames: Snapshot[], expected: Snapshot, names: Control[]) => {
      for (const frame of frames)
        for (const name of names) {
          assert.equal(frame[name].present, expected[name].present, `${theme}: ${name} presence`);
          assert.equal(frame[name].same, true, `${theme}: ${name} DOM identity`);
          assert.equal(frame[name].opacity, expected[name].opacity, `${theme}: ${name} opacity`);
          assert.equal(frame[name].text, expected[name].text, `${theme}: ${name} contents`);
          assert.deepEqual(frame[name].rect, expected[name].rect, `${theme}: ${name} geometry`);
        }
    };
    // B has never been displayed: hold its catalogue after Main confirms selection.
    await settle();
    const coldA = await take();
    await page.evaluate(() => {
      const button = document.querySelector('[data-model-trigger]')!;
      const edits: string[] = [];
      const observer = new MutationObserver(() => edits.push(button.textContent ?? ''));
      observer.observe(button, { childList: true, characterData: true, subtree: true });
      Object.assign(window, { coldModelEdits: edits, coldModelObserver: observer });
      window.sessionShellFixture.hold();
    });
    await select('b');
    await page.waitForFunction(() => window.sessionShellFixture.pending('selection') > 0);
    const coldTargetTitle = (await take()).title;
    assert.equal(coldTargetTitle.text, 'Session B');
    assert.equal(coldTargetTitle.same, true);
    await page.evaluate(() => window.sessionShellFixture.release('selection'));
    await page.waitForFunction(() => window.sessionShellFixture.pending('models') > 0);
    await page.evaluate(() => window.sessionShellFixture.publish());
    const coldWaiting = await capture();
    stable(coldWaiting, { ...coldA, title: coldTargetTitle }, [
      'title',
      'editor',
      'model',
      'permission',
      'action',
      'attach',
      'environment',
      'environmentStop',
      'sidebar',
    ]);
    for (const frame of coldWaiting) {
      assert.equal(frame.editor.readOnly, true);
      for (const name of ['permission', 'model', 'action', 'attach', 'environmentStop'] as const)
        assert.equal(frame[name].disabled, true);
    }
    assert.equal(
      await page.evaluate(() =>
        window.sessionShellFixture.requests.some(
          (request) => request.method === 'messages' && request.sessionId === 'b',
        ),
      ),
      false,
    );
    const coldFramesPromise = capture();
    await page.evaluate(() => window.sessionShellFixture.release('models'));
    const coldFrames = await coldFramesPromise;
    const coldB = await take();
    assert.equal(coldB.title.text, 'Session B');
    assert.equal(coldB.model.text, 'Model B Extended Reasoning Route中');
    let coldModelAdopted = false;
    for (const frame of coldFrames) {
      assert.equal(frame.title.text, 'Session B');
      assert.equal(frame.model.same, true);
      assert.equal(frame.model.opacity, '1');
      const expected = frame.model.text === coldA.model.text ? coldA : coldB;
      assert.equal(frame.model.text, expected.model.text);
      if (expected === coldB) coldModelAdopted = true;
      else assert.equal(coldModelAdopted, false, `${theme}: adopted model must not revert`);
      assert.equal(frame.model.rect[2], expected.model.rect[2]);
      assert.equal(frame.permission.rect[0], expected.permission.rect[0]);
    }
    const coldEdits = await page.evaluate(() => {
      const state = window as unknown as {
        coldModelEdits: string[];
        coldModelObserver: MutationObserver;
      };
      state.coldModelObserver.disconnect();
      return state.coldModelEdits;
    });
    assert.equal(
      coldEdits.some((text) => text.includes('选择模型')),
      false,
    );
    await page.evaluate(() => window.sessionShellFixture.resume());
    await ready('b');
    await select('a');
    await ready('a');
    // Cold history legitimately creates its first usage badge; warm restoration has its own identity baseline.
    await page.evaluate(() => window.resetShellIdentity());
    // Keep the cursor over the approval selector while navigation comes from another UI event.
    const hoverSelectors = {
      permission: '[data-permission-trigger]',
      model: '[data-model-trigger]',
      attach: '.composer-attach',
      action: '.composer-actions button',
      environmentStop: '.background-execution-stop',
    } as const;
    const hovered = new Map<keyof typeof hoverSelectors, Item>();
    for (const [name, selector] of Object.entries(hoverSelectors)) {
      await page.locator(selector).hover();
      await settle();
      hovered.set(name as keyof typeof hoverSelectors, (await take())[name as Control]);
    }
    await page.locator('[data-permission-trigger]').hover();
    await settle();
    const a = await take();
    await select('b');
    await ready('b');
    await settle();
    const b = await take();
    await select('a');
    await ready('a');
    await settle();
    await page.evaluate(() => window.sessionShellFixture.hold());
    await select('b');
    await page.waitForFunction(() => window.sessionShellFixture.pending('selection') > 0);
    const selection = await capture();
    for (const [name, selector] of Object.entries(hoverSelectors)) {
      await page.locator(selector).hover();
      await settle();
      const current = (await take())[name as Control],
        expected = hovered.get(name as keyof typeof hoverSelectors)!;
      assert.equal(
        current.background,
        expected.background,
        `${theme}: ${name} paused hover background`,
      );
      assert.equal(current.color, expected.color, `${theme}: ${name} paused hover color`);
      assert.equal(current.opacity, expected.opacity);
    }
    await page.locator(hoverSelectors.permission).hover();
    await settle();
    stable(selection, { ...a, title: b.title }, [
      'title',
      'editor',
      'permission',
      'model',
      'rate',
      'action',
      'attach',
      'environment',
      'environmentStop',
      'sidebar',
    ]);
    for (const frame of selection) {
      assert.equal(frame.editor.readOnly, true);
      for (const name of ['permission', 'model', 'action', 'attach', 'environmentStop'] as const)
        assert.equal(frame[name].disabled, true);
      assert.equal(frame.permission.background, a.permission.background);
      assert.equal(frame.permission.color, a.permission.color);
    }
    await page.evaluate(() => {
      for (const selector of [
        '[data-permission-trigger]',
        '[data-model-trigger]',
        '.composer-actions button',
        '.composer-attach',
        '.background-execution-stop',
      ])
        document.querySelector<HTMLButtonElement>(selector)?.click();
    });
    // Exercise actual pointerdown as well: Radix wraps the disabled native triggers.
    for (const selector of Object.values(hoverSelectors)) {
      const point = await page.locator(selector).evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
      });
      await page.mouse.click(point.x, point.y);
    }
    assert.equal(await page.locator('[role="menu"],[role="dialog"]').count(), 0);
    await page.evaluate(() => window.sessionShellFixture.release('selection'));
    await page.waitForFunction(
      () =>
        window.sessionShellFixture.pending('history') > 0 &&
        window.sessionShellFixture.pending('models') > 0,
    );
    const history = await capture();
    stable(history, b, [
      'title',
      'editor',
      'permission',
      'model',
      'rate',
      'action',
      'attach',
      'environment',
      'environmentStop',
      'sidebar',
    ]);
    for (const frame of history) {
      assert.equal(frame.permission.disabled, true);
      assert.equal(frame.model.disabled, true);
      assert.equal(frame.action.disabled, true);
    }
    await page.evaluate(() => window.sessionShellFixture.release('history'));
    const models = await capture();
    stable(models, b, [
      'title',
      'editor',
      'permission',
      'model',
      'rate',
      'action',
      'attach',
      'environment',
      'environmentStop',
      'sidebar',
    ]);
    for (const frame of models) assert.equal(frame.model.disabled, true);
    await page.evaluate(() => window.sessionShellFixture.resume());
    await ready('b');
    // Missing approval observations during routine recalibration retain only their display label.
    await settle();
    const readyB = await take();
    await page.evaluate(() => window.sessionShellFixture.refresh(true));
    await page.waitForFunction(
      () => document.querySelector<HTMLButtonElement>('[data-permission-trigger]')?.disabled,
    );
    const refresh = await capture();
    stable(refresh, readyB, [
      'title',
      'editor',
      'permission',
      'model',
      'rate',
      'action',
      'attach',
      'environment',
      'environmentStop',
      'sidebar',
    ]);
    await page.evaluate(() => window.sessionShellFixture.refresh(false));
    await ready('b');
    // Scope changes also close open menus and the full-permission confirmation.
    await select('a');
    await ready('a');
    await page.locator('[data-permission-trigger]').click();
    await page.getByRole('menuitemradio', { name: /完全访问/ }).click();
    assert.equal(await page.getByRole('alertdialog').count(), 1);
    await page.evaluate(() => window.sessionShellFixture.hold());
    await select('b');
    await page.waitForFunction(() => window.sessionShellFixture.pending('selection') > 0);
    await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
    await page.evaluate(() => window.sessionShellFixture.resume());
    await ready('b');
    await page.locator('[data-permission-trigger]').click();
    assert.equal(await page.getByRole('menu').count(), 1);
    await page.evaluate(() => window.sessionShellFixture.refresh(true));
    await page.waitForFunction(() => !document.querySelector('[role="menu"]'));
    await page.evaluate(() => window.sessionShellFixture.refresh(false));
    await ready('b');
    for (let i = 0; i < 100; i++) {
      const id = i % 2 ? 'b' : 'a';
      await select(id);
      await ready(id);
      const frame = await take();
      for (const name of [
        'permission',
        'model',
        'action',
        'attach',
        'editor',
        'environmentStop',
      ] as const)
        assert.equal(frame[name].opacity, '1');
      assert.equal(frame.permission.text, id === 'a' ? '自动审批' : '完全访问');
      assert.equal(frame.editor.text, `Draft ${id.toUpperCase()}`);
    }
    // A running empty draft keeps Stop; a normally disabled empty Send stays dim.
    for (const id of ['a', 'b']) {
      await select(id);
      await ready(id);
      await page.locator('.composer [role="textbox"]').click();
      await page.keyboard.press('ControlOrMeta+A');
      await page.keyboard.press('Backspace');
      await page.waitForFunction(
        () =>
          document.querySelector('.composer-actions button')?.getAttribute('aria-label') ===
          '停止任务',
      );
    }
    await select('a');
    await ready('a');
    await settle();
    const emptyStop = await take();
    assert.equal(emptyStop.action.label, '停止任务');
    await page.evaluate(() => window.sessionShellFixture.hold());
    await select('b');
    await page.waitForFunction(() => window.sessionShellFixture.pending('selection') > 0);
    const stopFrames = await capture();
    stable(stopFrames, emptyStop, ['editor', 'action']);
    await page.evaluate(() => window.sessionShellFixture.resume());
    await ready('b');
    await page.evaluate(() => window.sessionShellFixture.setActive(false));
    await page.waitForFunction(
      () =>
        document.querySelector('.composer-actions button')?.getAttribute('aria-label') ===
        '发送明确的新轮次',
    );
    await select('a');
    await ready('a');
    await settle();
    const emptySend = await take();
    assert.equal(emptySend.action.opacity, '1');
    await page.evaluate(() => window.sessionShellFixture.hold());
    await select('b');
    await page.waitForFunction(() => window.sessionShellFixture.pending('selection') > 0);
    const sendFrames = await capture();
    stable(sendFrames, emptySend, ['editor', 'action']);
    await page.evaluate(() => window.sessionShellFixture.resume());
    await ready('b');
    await page.evaluate(() => window.sessionShellFixture.fail(true));
    await page.waitForFunction(() => !document.querySelector('[data-permission-trigger]'));
    assert.equal(
      await page
        .locator('.environment-information')
        .innerText()
        .then((text) => text.includes('上次状态')),
      true,
    );
    assert.equal(await page.locator('.background-execution-stop').count(), 0);
    assert.equal(await page.locator('.composer').getAttribute('data-session-loading'), null);
    const requests = await page.evaluate(() =>
      window.sessionShellFixture.requests.map((request) => request.method),
    );
    assert.deepEqual(
      requests.filter((method) => writes.has(method)),
      [],
    );
    assert.deepEqual(errors, []);
    report.cases.push({
      theme,
      cold: { waiting: coldWaiting, frames: coldFrames, edits: coldEdits },
      a,
      b,
      selection,
      history,
      models,
      refresh,
      stopFrames,
      sendFrames,
      switches: 100,
      errors,
    });
    await page.close();
  }
  await Bun.write(
    process.argv.find((value, index) => index > 1 && !value.startsWith('--')) ??
      path.join(artifact, 'report.json'),
    JSON.stringify(report, null, 2),
  );
  console.log(
    JSON.stringify({
      browser: report.browser,
      themes: 2,
      ...(visualizeOnly
        ? { visualizeCases: report.cases.length }
        : shellDetailsOnly
          ? { shellDetailCases: report.cases.length }
          : pageNavigationOnly || scheduledLayoutOnly
            ? {
                [scheduledLayoutOnly ? 'scheduledLayoutCases' : 'pageNavigationCases']:
                  report.cases.length,
              }
            : sessionActionsOnly
              ? { sessionActionCases: report.cases.length }
              : sidebarOnly
                ? { sidebarActionCases: report.cases.length }
                : layoutOnly
                  ? { composerLayoutCases: report.cases.length }
                  : pluginSettingsOnly
                    ? { pluginSettingsCases: report.cases.length }
                    : menuOnly
                      ? { permissionMenuCases: report.cases.length }
                      : auditOnly
                        ? { sessionAuditCases: report.cases.length }
                        : composerOnly
                          ? { composerHandoffCases: report.cases.length }
                          : modelsOnly
                            ? { modelNavigationCases: report.cases.length }
                            : focused
                              ? { worktreeCases: report.cases.length }
                              : { switches: 200, heldFrames: 192 }),
      artifact,
    }),
  );
} finally {
  await browser.close();
  server.stop(true);
}
