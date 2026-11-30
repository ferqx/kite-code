import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';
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
  verifySessionRowActions,
  verifySidebarActions,
} from './sidebar-actions-browser.fixture';

// Explicit standalone fixture; it never loads Service, user data or the production diagnostics.
const directory = import.meta.dir;
const cache = path.resolve(directory, '../../../.cache');
mkdirSync(cache, { recursive: true });
const artifact = mkdtempSync(path.join(cache, 'session-shell-browser-'));
const output = path.join(artifact, 'dist');
const sessionActionsOnly = process.argv.includes('--session-actions');
const windowHeaderOnly = process.argv.includes('--window-header');
const pageNavigationOnly = windowHeaderOnly || process.argv.includes('--page-navigation');
const externalValidator = sessionActionsOnly || pageNavigationOnly;
const validatorFile = path.join(directory, '../../../packages/client/src/generated/validators.js');
await build({
  root: path.dirname(directory),
  configFile: false,
  envFile: false,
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
        { headers: { 'content-type': 'text/html' } },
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
      confirm(accepted: boolean): void;
      awaitingConfirmation(): boolean;
      sample(): {
        label: string | null;
        busy: boolean;
        locked: boolean;
        attempts: number;
        same: boolean;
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
  const permissionOnly = process.argv.includes('--permission-stability');
  const menuOnly = permissionOnly || process.argv.includes('--composer-menu');
  const auditOnly = process.argv.includes('--session-audit');
  const sidebarOnly = process.argv.includes('--sidebar-actions');
  const focused =
    worktreeOnly ||
    navigationOnly ||
    modelsOnly ||
    composerOnly ||
    layoutOnly ||
    menuOnly ||
    auditOnly ||
    sidebarOnly ||
    pageNavigationOnly ||
    sessionActionsOnly;
  if (pageNavigationOnly)
    report.cases.push(
      ...(await verifyPageNavigation(browser, server.url.toString(), artifact, windowHeaderOnly)),
    );
  if (permissionOnly) {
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
          `${server.url.toString()}?long-history&manage-sessions&metrics=${width === 500 ? 'cache' : 'both'}`,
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
        assert(Math.abs(spacing - 8) < 0.5, 'context-to-model gap is 8px');
        if (!permissionOnly) {
          await model.click();
          const popover = page.locator('.model-effort-popover');
          await popover.waitFor();
          assert.equal(await popover.getAttribute('data-side'), 'top');
          assert.equal(await popover.getAttribute('data-align'), 'center');
          await page.waitForFunction(() => {
            const trigger = document.querySelector('[data-model-trigger]')!.getBoundingClientRect();
            const panel = document.querySelector('.model-effort-popover')!.getBoundingClientRect();
            const desired = trigger.x + trigger.width / 2 - panel.width / 2;
            return (
              panel.x >= 11 &&
              panel.right <= innerWidth - 11 &&
              (desired < 12 ||
                desired + panel.width > innerWidth - 12 ||
                Math.abs(desired - panel.x) < 1)
            );
          });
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
        for (const overlay of ['permission', 'model', 'attachment']) {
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
        const beforePermission = await editor.evaluate((node) => {
          const style = getComputedStyle(node);
          const original = node;
          const viewport = document.querySelector('.conversation-viewport')!;
          const fixture = window.sessionShellFixture;
          const request = fixture.bridge.request;
          let release!: (success: boolean) => void;
          let confirm: ((accepted: boolean) => void) | undefined;
          let projectedMode: 'auto' | 'accept_edits' | 'full' = 'auto';
          let projectedRevision = 0;
          let observation: number | undefined;
          let attempts = 0;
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
              fixture.refresh(false);
              if (!(await result)) {
                submission = { ...original, phase: 'failed', error: 'host_control_conflict' };
                fixture.refresh(false);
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
              submission = { ...original, phase: 'applied', receipt };
              fixture.refresh(false);
              return receipt;
            }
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
              fixture.refresh(false);
            },
            awaitingConfirmation: () => !!confirm,
            confirm: (accepted) => {
              const complete = confirm;
              confirm = undefined;
              complete?.(accepted);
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
                locked: button.disabled,
                attempts,
                same:
                  current === original &&
                  viewport === document.querySelector('.conversation-viewport'),
                opacity: style.opacity,
                color: style.color,
                visible: style.visibility,
                disabled: current.disabled,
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
          return {
            opacity: style.opacity,
            color: style.color,
            scroll: viewport.scrollTop,
            messages: viewport.querySelectorAll('[data-message-id]').length,
          };
        });
        assert(beforePermission.scroll > 0);
        const permissionFrames: ReturnType<Window['permissionSwitch']['sample']>[] = [];
        async function checkPermission(
          label: string,
          busy: boolean,
          locked: boolean,
          disabled: boolean,
          attempts: number,
        ) {
          const expected = { label, busy, locked, disabled, attempts };
          await page.waitForFunction((expected) => {
            const frame = window.permissionSwitch.sample();
            return (
              frame.label === expected.label &&
              frame.busy === expected.busy &&
              frame.locked === expected.locked &&
              frame.disabled === expected.disabled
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
          for (const { buttonOpacities, ...frame } of frames) {
            assert(buttonOpacities.length > 0);
            assert(buttonOpacities.every((opacity) => opacity === '1'));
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
        await checkPermission('工作区内修改', true, true, true, 1);
        await page.screenshot({
          path: path.join(artifact, `${theme}-${width}-permission-pending.png`),
        });
        await page.evaluate(() => window.permissionSwitch.release(true));
        await checkPermission('工作区内修改', true, true, false, 1);
        const hit = (await permission.boundingBox())!;
        await page.mouse.click(hit.x + hit.width / 2, hit.y + hit.height / 2);
        assert.equal(await page.getByRole('menu').count(), 0);
        await page.evaluate(() => window.permissionSwitch.readback());
        await checkPermission('工作区内修改', false, false, false, 1);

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
        await checkPermission('完全访问', true, true, true, 2);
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
        await editor.fill('');
        await page.locator('.composer-context-usage').hover();
        await page.getByRole('tooltip').waitFor();
        assert.equal(
          await page.getByRole('tooltip').locator('.composer-context-section').count(),
          2,
        );
        assert((await page.getByRole('tooltip').textContent())?.includes('缓存命中率'));
        assert((await page.getByRole('tooltip').textContent())?.includes('上下文占用'));
        assert.equal(
          await page.getByRole('tooltip').locator('.composer-context-meter').count(),
          width === 500 ? 0 : 1,
        );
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
      ...(await verifySettingsGeometry(browser, server.url.toString(), artifact)),
      ...(await verifyMcpSettingsProduct(browser, server.url.toString(), artifact)),
      ...(await verifyMcpFailureFeedback(browser, server.url.toString(), artifact)),
      ...(await verifyMcpCustomForms(browser, server.url.toString(), artifact)),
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
      assert.equal(frame.permission.text, id === 'a' ? '自动审核' : '完全访问');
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
      ...(pageNavigationOnly
        ? { pageNavigationCases: report.cases.length }
        : sessionActionsOnly
          ? { sessionActionCases: report.cases.length }
          : sidebarOnly
            ? { sidebarActionCases: report.cases.length }
            : layoutOnly
              ? { composerLayoutCases: report.cases.length }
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
