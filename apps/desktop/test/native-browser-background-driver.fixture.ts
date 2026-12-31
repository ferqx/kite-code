import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { WebContentsView } from 'electron';
import type { _electron as ElectronLauncher } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import type { NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage } from './native-root-page.fixture';

const [root, outdir, executablePath, ownerPackage, origin] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
];
const { _electron } = createRequire(ownerPackage)('playwright') as {
  _electron: typeof ElectronLauncher;
};
const stamps: { phase: string; at: number }[] = [];
const phase = (name: string) => {
  stamps.push({ phase: name, at: Date.now() });
  console.error('browser_background_phase', name);
};
phase('launch');
const launch = (profile: string) =>
  _electron.launch({
    executablePath,
    args: [outdir, `--user-data-dir=${join(root, profile)}`],
    cwd: outdir,
    env: {
      HOME: root,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      ...loopbackModelEnvironment(new URL(origin)),
    },
    timeout: 15000,
  });
let app = await launch('electron-data');
const quit = async () => {
  const child = app.process();
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  await exited;
};
type Facts = {
  effects: { at: number; receipt: string }[];
  requests: string[];
  runs: { id: string; status: string; completedCursor: number | null }[];
  tools: { adapterId: string; state: string; completedCursor: number | null }[];
};
const facts = () => fetch(`${origin}/facts`).then((reply) => reply.json()) as Promise<Facts>;
async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, name: string) {
  const deadline = Date.now() + 18000;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    if (Date.now() >= deadline) throw Error(`${name}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

try {
  const page = await nativeRootPage(app, 15000);
  page.setDefaultTimeout(12000);
  phase('window_ready');
  const state = () =>
    page.evaluate(async () => {
      const bridge = window.kiteNative!;
      return (await bridge.request({ method: 'state', generation: 1 })) as NativeState;
    });
  const select = async (title: string, sessionId: string) => {
    const button = page.getByRole('button', { name: title, exact: true });
    await button.click();
    await page.locator('.session-header').getByText(title, { exact: true }).waitFor();
    await until(state, (value) => value.selection?.session.id === sessionId, 'selection');
  };
  const observePage = () =>
    app.evaluate(async ({ BaseWindow, webContents }, url) => {
      const matches = webContents
        .getAllWebContents()
        .filter((contents) => contents.getURL() === url);
      const contents = matches[0];
      if (matches.length !== 1 || !contents) return null;
      const views = BaseWindow.getAllWindows().flatMap((window) => window.contentView.children);
      const view = views.find(
        (candidate): candidate is WebContentsView =>
          'webContents' in candidate && candidate.webContents === contents,
      );
      if (!view) throw Error('exact_native_view_missing');
      return {
        id: contents.id,
        visible: view.getVisible(),
        document: (await contents.executeJavaScript(
          "({started:performance.timeOrigin,result:document.querySelector('#receipt')?.textContent})",
        )) as { started: number; result: string },
      };
    }, `${origin}/page`);
  await select('Browser A', 'browser-a');
  await selectNativeFixtureModel(page, 'fixture');
  await page
    .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
    .fill(
      `BROWSER_BACKGROUND_ACCEPTANCE 先读出发计划.txt，在内置浏览器打开 ${origin}/page，展开西湖路线并收藏一次，再读行程备注.txt。`,
    );
  const card = page.locator('.browser-task-card:visible');
  const preview = card.locator('.browser-task-viewport img');
  const decodePreview = () =>
    preview.evaluate(async (node) => {
      const image = node as HTMLImageElement;
      const source = image.src;
      try {
        await image.decode();
      } catch (error) {
        // Revealing the dock resizes the page. A new live frame can interrupt
        // decode on this same element. Verify both JPEGs in that case.
        if (
          !(error instanceof DOMException && error.name === 'EncodingError') ||
          !image.isConnected ||
          image.src === source
        )
          throw error;
        const previous = new Image();
        previous.src = source;
        await previous.decode();
        await image.decode();
      }
    });
  const checkCardLayout = async (expected: 'running') => {
    await decodePreview();

    const layout = await card.evaluate((node) => {
      const viewport = node.querySelector('.browser-task-viewport')!.getBoundingClientRect();
      const screen = node.querySelector('.browser-task-screen')!.getBoundingClientRect();
      const image = node.querySelector('img')!;
      const frame = image.getBoundingClientRect();
      const header = node.querySelector('.browser-task-details')!.getBoundingClientRect();
      const bounds = node.getBoundingClientRect();
      const source = node.querySelector('.browser-task-caption')!;
      const caption = getComputedStyle(source.querySelector('bdi')!);
      return {
        singleLine: caption.whiteSpace === 'nowrap' && caption.textOverflow === 'ellipsis',
        state: node.getAttribute('data-state'),
        above: header.bottom < screen.top && Math.abs(header.left - screen.left) < 1,
        overflow: source.scrollWidth - source.clientWidth,
        aspect: viewport.width / viewport.height,
        screenHeight: screen.height,
        screenWidth: screen.width,
        border: Number.parseFloat(getComputedStyle(node).borderLeftWidth),
        frameWidth: frame.width,
        frameHeight: frame.height,

        contained:
          frame.width <= viewport.width + 0.1 &&
          frame.height <= viewport.height + 0.1 &&
          Math.abs(frame.width / frame.height - image.naturalWidth / image.naturalHeight) < 0.01 &&
          Math.abs(frame.left + frame.right - viewport.left - viewport.right) < 1 &&
          Math.abs(frame.top + frame.bottom - viewport.top - viewport.bottom) < 1 &&
          Math.min(viewport.width - frame.width, viewport.height - frame.height) < 0.5,
        width: bounds.width,
        height: bounds.height,
      };
    });
    assert.equal(layout.state, expected);
    assert.ok(layout.singleLine);
    assert.ok(layout.overflow <= 1 && Math.abs(layout.aspect - 3 / 2) < 0.01);
    assert.ok(layout.screenHeight > 0 && layout.above && layout.contained, JSON.stringify(layout));
    return layout;
  };
  const dock = page.getByRole('button', { name: '浏览面板', exact: true });
  const checkReturn = async (stage: 'running' | 'completed') => {
    const previous = await preview.evaluateHandle((image) => ({
      image,
      card: image.closest('.browser-task-card'),
      tree: image.closest('.conversation-cache-entry'),
      source: image.getAttribute('src'),
    }));
    await select('Browser B', 'browser-b');
    assert.equal(await card.count(), 0);
    const audit = await previous.evaluateHandle((prior) => {
      const samples: string[] = [];
      let frame = 0;
      const read = () => {
        const user = document.querySelector('.conversation-viewport .message.user');
        if (!user?.textContent?.includes('BROWSER_BACKGROUND_ACCEPTANCE')) return;
        const element = document.querySelector('.browser-task-card');
        const img = element?.querySelector<HTMLImageElement>('.browser-task-viewport img');
        const value = [
          user.closest('.conversation-cache-entry') === prior.tree ? 'retained' : 'new',
          !element ? 'no-card' : element === prior.card ? 'same-card' : 'new-card',
          !img ? 'placeholder' : img === prior.image ? 'same-image' : 'new-image',
          img?.complete && img.naturalWidth ? 'decoded' : 'blank',
          img?.getAttribute('src') === prior.source ? 'same-source' : 'changed',
          element?.querySelector('.browser-task-caption bdi')?.textContent,
          element?.querySelector('.browser-task-status')?.textContent,
          element?.getBoundingClientRect().height,
          element?.closest('.conversation-trace-turn')?.querySelectorAll('.conversation-trace')
            .length,
          element &&
            Math.round(element.getBoundingClientRect().top - user.getBoundingClientRect().top),
        ].join('/');
        if (samples.at(-1) !== value) samples.push(value);
      };
      const tick = () => {
        read();
        frame = requestAnimationFrame(tick);
      };
      tick();
      return {
        stop() {
          cancelAnimationFrame(frame);
          read();
          return samples;
        },
      };
    });
    await select('Browser A', 'browser-a');
    await preview.waitFor();
    await decodePreview();
    await page.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>('.browser-task-card')?.disabled,
    );
    const samples = await audit.evaluate(({ stop }) => stop());
    await audit.dispose();
    await previous.dispose();
    console.error('browser_card_restore', stage, samples);
    assert.equal(await dock.getAttribute('aria-expanded'), 'false');
    return samples;
  };
  const watched = await page.evaluateHandle(() => {
    const samples: string[] = [];
    const statuses: string[] = [];
    const statusAudit: unknown[] = [];
    const sample = () => {
      const state = [
        document.querySelector('.session-tabs-toggle')?.getAttribute('aria-expanded'),
        document.querySelectorAll('.browser-task-card').length,
        document.querySelectorAll('[aria-label="浏览器控制"],[aria-label="指向注释"]').length,
      ].join(',');
      if (samples.at(-1) !== state) samples.push(state);
      const element = document.querySelector<HTMLElement>('.browser-task-card');
      const label = element?.querySelector('.browser-task-status')?.textContent;
      if (label && statuses.at(-1) !== label)
        statusAudit.push({
          label,
          at: Date.now(),
          visible: element?.checkVisibility(),
          disabled: element?.hasAttribute('disabled'),
          title: element?.querySelector('.browser-task-caption bdi')?.textContent,
          header: document.querySelector('.breadcrumb strong')?.textContent,
        });
      if (label && statuses.at(-1) !== label) statuses.push(label);
    };
    const observer = new MutationObserver(sample);
    observer.observe(document.body, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
    });
    sample();
    return { samples, statuses, statusAudit, observer };
  });
  await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
  phase('sent_a');
  const original = await until(
    observePage,
    (value) => value?.document.result === '未收藏' && !value.visible,
    'original_page_not_in_background',
  );
  assert.ok(original);
  await until(facts, (value) => value.requests.includes('preview-gated'), 'first_tool_not_done');
  assert.equal((await facts()).effects.length, 0);
  phase('initial_browser_tool_finished');
  await card.waitFor();
  assert.equal(await card.count(), 1);
  await card.getByText('西湖漫步 · 杭州一日游路线').waitFor();
  assert.equal(await card.locator('.browser-task-status').innerText(), 'Agent 正在操作');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const initialLayout = await checkCardLayout('running');
  assert.equal(initialLayout.width, 288);
  // Fractional display scaling can snap the 1px border to a physical pixel.
  assert.ok(Math.abs(initialLayout.screenWidth + 2 * initialLayout.border - 272) < 0.05);
  assert.ok(initialLayout.height > initialLayout.screenHeight);
  await page
    .locator(
      '.browser-task-heading, .browser-task > .conversation-trace > .conversation-trace-trigger',
    )
    .waitFor();
  assert.equal(await dock.getAttribute('aria-expanded'), 'false');
  const initial = await watched.evaluate(({ samples }) => samples);
  assert.deepEqual(initial, ['false,0,0', 'false,1,0']);
  await decodePreview();
  assert.equal(await card.locator('.browser-task-pointer').count(), 0);
  // Keep the model response gated longer than one structured wait. No
  // activity timeout may turn a quiet page into a completed result.
  const idle = await facts();
  for (let i = 0; i < 11; i++) {
    await page.waitForTimeout(1000);
    assert.equal(await card.getAttribute('data-state'), 'running');
    assert.equal(await page.locator('.browser-task-screen:visible').count(), 1);
    assert.deepEqual((await facts()).requests, idle.requests);
    assert.equal((await facts()).effects.length, 0);
  }
  phase('quiet_page_still_running');
  const firstFrame = await preview.getAttribute('src');
  await card.screenshot({ path: join(root, 'before-click.png') });
  const runningReturn = await checkReturn('running');
  const actionPoint = await app.evaluate(async ({ webContents }, id) => {
    const contents = webContents.fromId(id)!;
    return (await contents.executeJavaScript(`(() => {
      const { x, y, width, height } = document.querySelector('#route').getBoundingClientRect();
      return { x: (x + width / 2) / innerWidth, y: (y + height / 2) / innerHeight };
    })()`)) as { x: number; y: number };
  }, original.id);
  const showRoute = await fetch(`${origin}/show-route`, { method: 'POST' });
  assert.equal(showRoute.status, 204);
  await until(
    facts,
    (value) => value.requests.includes('later-tool-gated'),
    'preview_action_missing',
  );
  const pointer = card.locator('.browser-task-pointer');
  await pointer.waitFor();
  const location = await pointer.evaluate((p) => ({
    x: parseFloat(p.style.left) / 100,
    y: parseFloat(p.style.top) / 100,
  }));
  assert.ok(
    Math.abs(location.x - actionPoint.x) < 0.005 && Math.abs(location.y - actionPoint.y) < 0.005,
  );
  // The action is in the lower-right of the preview. Check the painted tip,
  // not only the wrapper coordinates, to catch a reflected SVG.
  const checkPointer = async () => {
    const arrow = await pointer.evaluate((node) => {
      const path = node.querySelector('path')!;
      const tip = path.getPointAtLength(0).matrixTransform(path.getScreenCTM()!);
      const bounds = path.getBoundingClientRect();
      const anchor = node.getBoundingClientRect();
      const screen = node.closest('.browser-task-screen')!.getBoundingClientRect();
      const image = node.parentElement!.querySelector('img')!.getBoundingClientRect();
      return {
        text: node.textContent,
        fill: getComputedStyle(path).fill,
        visible:
          bounds.top >= screen.top &&
          bounds.bottom <= screen.bottom &&
          bounds.left >= screen.left &&
          bounds.right <= screen.right,
        framed:
          Math.abs((tip.x - image.left) / image.width - parseFloat(node.style.left) / 100) < 0.01 &&
          Math.abs((tip.y - image.top) / image.height - parseFloat(node.style.top) / 100) < 0.01,
        aligned: Math.hypot(tip.x - anchor.left, tip.y - anchor.top) < 0.5,
        pointsUpLeft: Math.hypot(tip.x - bounds.left, tip.y - bounds.top) < 0.5,
      };
    });
    assert.deepEqual(arrow, {
      text: '',
      fill: 'rgb(0, 122, 255)',
      visible: true,
      framed: true,
      aligned: true,
      pointsUpLeft: true,
    });
  };
  await checkPointer();
  await page.waitForFunction((first) => {
    const image = document.querySelector<HTMLImageElement>('.browser-task-viewport img');
    return image?.complete && !!image.naturalWidth && image.src !== first;
  }, firstFrame);
  assert.equal(await dock.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await observePage(), original);
  phase('same_document_live_preview_updated');
  await page.screenshot({ path: join(root, 'background.png'), scale: 'css' });
  const theme = await page.evaluate(() => {
    const original = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = 'dark';
    return original;
  });
  await page.screenshot({ path: join(root, 'background-dark.png'), scale: 'css' });
  const browserRow = page.locator(
    '.browser-task-heading:visible, .browser-task > .conversation-trace > .conversation-trace-trigger:visible',
  );
  assert.equal(await browserRow.count(), 1);
  assert.equal(await browserRow.getAttribute('aria-expanded'), 'false');
  assert.ok(
    await card.evaluate(
      (node) =>
        node.nextElementSibling?.matches('.browser-task-heading, .conversation-trace') &&
        !node.closest(
          '.agent-turn-content, .conversation-trace, .conversation-trace-process, [data-slot="trace"]',
        ),
    ),
  );
  assert.ok((await browserRow.innerText()).trim());
  assert.equal(
    await browserRow.locator('.tool-step-target, .conversation-trace-progress').count(),
    0,
  );
  const toolIcon = await browserRow.locator('svg').first().innerHTML();
  const rowBounds = (await browserRow.boundingBox())!;
  const cardBounds = (await card.boundingBox())!;
  await card.screenshot({ path: join(root, 'running.png') });
  // Constrain the actual card to a narrow column while the long site title is still visible.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await card.evaluate((node) => {
    node.style.maxWidth = '240px';
  });
  const narrow = await checkCardLayout('running');
  await checkPointer();
  assert.equal(narrow.width, 240);
  assert.ok(Math.abs(narrow.screenWidth + 2 * narrow.border - 224) < 0.05);
  assert.ok(narrow.height > narrow.screenHeight);
  assert.ok(narrow.height < initialLayout.height);
  assert.ok(
    await card
      .locator('.browser-task-caption bdi')
      .evaluate(
        (title) =>
          getComputedStyle(title).textOverflow === 'ellipsis' &&
          title.scrollWidth >= title.clientWidth,
      ),
  );
  assert.equal(await pointer.evaluate((node) => getComputedStyle(node).transitionDuration), '0s');
  await card.screenshot({ path: join(root, 'narrow.png') });
  await card.evaluate((node) => {
    node.style.removeProperty('max-width');
  });
  await page.emulateMedia({ reducedMotion: null });
  const gap = rowBounds.y - cardBounds.y - cardBounds.height;
  assert.ok(gap > 0);
  await page.screenshot({
    path: join(root, 'task.png'),
    clip: {
      x: cardBounds.x - 12,
      y: cardBounds.y - 10,
      width: cardBounds.width + 24,
      height: rowBounds.y + rowBounds.height - cardBounds.y + 22,
    },
  });
  await card.click();
  await page.locator('[role="tab"][data-state="active"] .session-tab-control-icon').waitFor();
  assert.equal(
    await page.locator('[role="tab"][data-state="active"] .session-tab-control-icon').innerHTML(),
    toolIcon,
  );
  const opened = await until(observePage, (value) => value?.visible === true, 'page_not_revealed');
  assert.deepEqual(opened, { ...original, visible: true });
  assert.equal(await page.locator('.native-browser-address').isEnabled(), true);
  await page.locator('.native-browser-viewport[aria-busy="false"]:visible').waitFor();
  await card.locator('.browser-panel-notice').waitFor();
  assert.equal(await preview.isVisible(), false);
  await page.screenshot({ path: join(root, 'agent.png'), scale: 'css' });
  await page
    .locator('[role="tab"][data-state="active"]')
    .screenshot({ path: join(root, 'controlled-tab.png') });
  const { manual, guest } = await app.evaluate(async ({ BaseWindow, webContents }, id) => {
    const contents = webContents.fromId(id)!;
    const owner = BaseWindow.getAllWindows().find((win) =>
      win.contentView.children.some((v) => 'webContents' in v && v.webContents === contents),
    )!;
    const visible = owner.contentView.children.filter(
      (v): v is WebContentsView => v.getVisible() && 'webContents' in v,
    );
    if (visible.at(-1)?.webContents !== contents)
      throw Error(
        'native_page_covered:' +
          JSON.stringify(visible.map((v) => [v.webContents.id, v.getBounds()])),
      );
    const position = await contents.executeJavaScript(`(() => {
      const { x,y,width,height } = document.querySelector('#manual').getBoundingClientRect();
      return { x:Math.round(x+width/2), y:Math.round(y+height/2) };
    })()`);
    contents.focus();
    for (const type of ['mouseDown', 'mouseUp'] as const)
      contents.sendInputEvent({ type, ...position, button: 'left', clickCount: 1 });
    contents.sendInputEvent({ type: 'mouseWheel', ...position, deltaY: -100, canScroll: true });
    const manual = await contents.executeJavaScript(`new Promise(resolve => {
      const deadline = performance.now()+2000;
      const sample = () => {
        const test = { clicks: document.querySelector('output').textContent,
          scrolled: scrollY > 0, glow: !!document.querySelector('[id^=kite-control-]')?.shadowRoot?.querySelector('div') };
        if (test.clicks === '1' && test.scrolled || performance.now()>deadline) {
          scrollTo(0,0); resolve(test);
        } else requestAnimationFrame(sample);
      };
      sample();
    })`);
    const guest = (await contents.capturePage()).toPNG().toString('base64');
    return { manual, guest };
  }, original.id);
  writeFileSync(join(root, 'page.png'), Buffer.from(guest, 'base64'));
  assert.deepEqual(manual, { clicks: '1', scrolled: true, glow: false });
  assert.equal((await facts()).effects.length, 0);
  await page.evaluate((theme) => {
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
  }, theme);
  phase('agent_tab_interactive');
  await dock.click();
  await until(observePage, (value) => value?.visible === false, 'user_collapse_missing');
  await card.click();
  await until(observePage, (value) => value?.visible === true, 'second_reveal_missing');

  const dismiss = async () => {
    await page.getByRole('button', { name: /^移至后台：/ }).click();
    const dismissed = await until(
      observePage,
      (value) => value?.visible === false,
      'live_tab_not_dismissed',
    );
    assert.deepEqual(dismissed, { ...original, visible: false });
    assert.equal(await dock.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('.session-tab').count(), 0);
    assert.equal(await card.getAttribute('data-background'), 'true');
    assert.equal(await card.isEnabled(), true);
    assert.equal(await preview.count(), 1);
  };
  await dismiss();
  await card.click();
  const resumed = await until(
    observePage,
    (value) => !!value?.visible,
    'dismissed_page_not_resumed',
  );
  assert.deepEqual(resumed, { ...original, visible: true });
  await dismiss();
  await browserRow.click();
  await page
    .locator('.browser-task-steps li, .browser-task .conversation-trace-steps > *')
    .first()
    .waitFor();
  phase('same_live_page_dismissed_again');
  await select('Browser B', 'browser-b');
  const hidden = await until(
    observePage,
    (value) => value?.visible === false,
    'original_page_not_hidden',
  );
  assert.deepEqual(hidden, { ...original, visible: false });
  const selectionAudit = await page.evaluateHandle(() => {
    const target = document.querySelector('.session-header');
    if (!target) throw Error('background_header_missing');
    const sample = () =>
      target.isConnected &&
      target.querySelector('.breadcrumb strong')?.textContent?.trim() === 'Browser B';
    const audit = { sawOther: !sample(), count: 0 };
    new MutationObserver(() => {
      audit.count++;
      if (!sample()) audit.sawOther = true;
    }).observe(document.documentElement, { subtree: true, attributes: true, childList: true });
    return audit;
  });
  phase('b_visible_a_hidden');
  const baseline = await facts();
  assert.equal(baseline.effects.length, 0);
  assert.equal(baseline.runs.length, 1);
  assert.equal(baseline.runs[0]?.completedCursor, null);
  const release = await fetch(`${origin}/release`, { method: 'POST' });
  assert.equal(release.status, 204);
  const acted = await until(
    facts,
    (value) => value.effects.length > 0,
    'background_page_effect_missing',
  );
  assert.equal(acted.effects.length, 1);
  assert.equal(acted.effects[0]?.receipt, 'marked');
  assert.equal((await state()).selection?.session.id, 'browser-b');
  phase('page_effect_observed_while_b_visible');

  const terminal = await until(
    facts,
    (value) => value.runs.some((run) => run.completedCursor !== null),
    'original_run_terminal_missing',
  );
  assert.equal(terminal.runs.length, 1);
  const run = terminal.runs[0]!;
  assert.equal(run.id, baseline.runs[0]?.id);
  assert.equal(run.status, 'completed');
  const ordered = terminal.tools;
  assert.deepEqual(
    ordered.map((tool) => tool.adapterId),
    [
      'files.read',
      'browser.execute',
      'browser.execute',
      'browser.execute',
      'browser.execute',
      'files.read',
    ],
  );
  assert.ok(ordered.every((tool) => tool.state === 'succeeded'));
  let previousCursor = 0;
  for (const tool of ordered) {
    assert.ok(tool.completedCursor && tool.completedCursor > previousCursor);
    previousCursor = tool.completedCursor;
  }
  assert.ok(previousCursor < run.completedCursor!, 'tool receipts precede the same run terminal');
  assert.deepEqual(terminal.requests, [
    'read-plan',
    'initial-tool',
    'preview-gated',
    'later-tool-gated',
    'verify-background',
    'read-notes',
    'final',
  ]);
  assert.equal(terminal.effects.length, 1);
  const finishedHidden = await observePage();
  assert.deepEqual(finishedHidden, {
    ...original,
    visible: false,
    document: { ...original.document, result: '已收藏' },
  });
  assert.equal((await state()).selection?.session.id, 'browser-b');
  assert.equal(await page.getByText('BACKGROUND MARKER COMPLETE', { exact: true }).count(), 0);
  const audit = await selectionAudit.jsonValue();
  assert.equal(audit.sawOther, false);
  await selectionAudit.dispose();
  phase('a_terminal_under_b');
  const marker = await app.evaluate(
    async ({ webContents }, id) =>
      webContents.fromId(id)!.executeJavaScript(`(() => {
      const r = document.querySelector('#marker').getBoundingClientRect();
      return { x:r.x/innerWidth, y:r.y/innerHeight, w:r.width/innerWidth, h:r.height/innerHeight, aspect:innerWidth/innerHeight };
    })()`) as Promise<{ x: number; y: number; w: number; h: number; aspect: number }>,
    original.id,
  );

  await select('Browser A', 'browser-a');
  await page.getByText('BACKGROUND MARKER COMPLETE', { exact: true }).waitFor();
  assert.equal(await page.getByText('BACKGROUND MARKER COMPLETE', { exact: true }).count(), 1);
  const restored = await observePage();
  assert.deepEqual(restored?.document, finishedHidden?.document);
  assert.equal(restored?.id, original.id);
  assert.equal((await facts()).effects.length, 1);
  phase('same_page_restored');
  await card.waitFor();
  await card.getByText('已完成', { exact: true }).waitFor();
  assert.equal(await card.getAttribute('data-background'), 'true');
  assert.equal(await page.locator('.session-tab').count(), 0);
  assert.equal(await dock.getAttribute('aria-expanded'), 'false');
  await decodePreview();
  assert.equal(await card.locator('.browser-task-screen').isVisible(), true);
  assert.equal(await card.locator('.browser-task-pointer').count(), 0);
  assert.equal(await browserRow.getAttribute('aria-expanded'), 'true');
  assert.ok(await browserRow.isVisible());
  assert.ok(
    (await page
      .locator('.browser-task-steps li, .browser-task .conversation-trace-steps > *')
      .count()) >= 2,
  );
  await page
    .locator('.browser-task')
    .screenshot({ path: join(root, 'completed-steps.png'), scale: 'css' });
  await browserRow.click();
  assert.equal((await facts()).effects.length, 1);
  await card.click();
  const icon = page.locator('[role="tab"][data-state="active"] .session-tab-site-icon canvas');
  const favicon = await icon.evaluate((canvas) =>
    Array.from((canvas as HTMLCanvasElement).getContext('2d')!.getImageData(8, 8, 1, 1).data),
  );
  assert.deepEqual(favicon, [36, 92, 84, 255]);
  await page
    .locator('[role="tab"][data-state="active"]')
    .screenshot({ path: join(root, 'site-tab.png') });
  await until(observePage, (value) => value?.visible === true, 'completed_page_not_visible');
  const { transitions, statuses } = await watched.evaluate(({ samples, statuses, observer }) => {
    observer.disconnect();
    return { transitions: samples, statuses };
  });
  const statusAudit = await watched.evaluate(({ statusAudit }) => statusAudit);
  assert.deepEqual(statuses, ['Agent 正在操作', '已完成'], JSON.stringify(statusAudit));
  assert.ok(transitions.every((state) => state.endsWith(',0') && !state.includes(',2,')));
  assert.equal(await card.count(), 1);
  await page.screenshot({ path: join(root, 'released.png'), scale: 'css' });
  phase('favicon_restored');
  await dock.click();
  await until(observePage, (value) => value?.visible === false, 'released_page_not_hidden');
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
  });
  await card.screenshot({ path: join(root, 'completed.png') });
  // The dark-gold fill is specific to the completed action on this local page.
  // Verify the marker at its actual position in the full viewport.
  const completedPixels = await preview.evaluate((element, marker) => {
    const image = element as HTMLImageElement;
    const { naturalWidth: w, naturalHeight: h } = image;
    if (Math.abs(w / h - marker.aspect) > 0.01) throw Error('cropped_browser_preview');
    const context = new OffscreenCanvas(w, h).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(
      marker.x * w,
      marker.y * h,
      marker.w * w,
      marker.h * h,
    ).data;
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4)
      if (
        pixels[i]! > 238 &&
        pixels[i + 1]! >= 198 &&
        pixels[i + 1]! < 233 &&
        pixels[i + 2]! > 112 &&
        pixels[i + 2]! < 159
      )
        count++;
    return count;
  }, marker);
  assert.ok(completedPixels > 60, `missing_final_mark:${completedPixels}`);
  const finalLayout = await card.boundingBox();
  assert.ok(finalLayout && finalLayout.height < initialLayout.height);
  assert.equal(finalLayout.width, 264);
  const spacing = await card.evaluate((element) => {
    const caption = element.querySelector('.browser-task-caption')!.getBoundingClientRect();
    const status = element.querySelector('.browser-task-status')!.getBoundingClientRect();
    return [getComputedStyle(element).padding, status.top - caption.bottom];
  });
  assert.deepEqual(spacing, ['8px', 4]);
  const completedReturn = await checkReturn('completed');
  await card.getByText('已完成', { exact: true }).waitFor();
  await decodePreview();
  assert.equal(await card.locator('.browser-task-screen').isVisible(), true);
  assert.equal(await card.locator('.browser-task-pointer').count(), 0);
  const summary = page.locator('button.agent-turn-summary:visible').last();
  if ((await summary.getAttribute('aria-expanded')) !== 'true') await summary.click();
  const turn = page.locator('.conversation-trace-turn').filter({ has: card });
  const rows = turn.locator(
    '.conversation-trace:visible:not(.browser-task .conversation-trace), .browser-task, .agent-turn-final',
  );
  await rows.filter({ hasText: '行程备注.txt' }).waitFor();
  const order = await rows.allTextContents();
  assert.equal(order.length, 4);
  assert.equal(order[0], '读取了文件');
  assert.ok(order[1]?.includes('已完成'));
  assert.ok(order[2]?.includes('行程备注.txt'));
  assert.ok(order[3]?.includes('BACKGROUND MARKER COMPLETE'));
  const thoughtGroup = turn.locator('.browser-task > .conversation-trace');
  const thoughtToggle = thoughtGroup.locator(':scope > .conversation-trace-trigger');
  assert.equal(await thoughtToggle.getAttribute('aria-expanded'), 'false');
  await turn.screenshot({ path: join(root, 'tool-order.png'), scale: 'css' });
  const checkThoughts = async () => {
    if ((await thoughtToggle.getAttribute('aria-expanded')) !== 'true') await thoughtToggle.click();
    const thoughts = thoughtGroup.locator('.conversation-reasoning');
    await thoughts.nth(2).waitFor();
    assert.equal(await thoughts.count(), 3);
    assert.equal(await thoughtGroup.locator('.browser-task').count(), 0);
    assert.equal(await turn.locator('.browser-task-heading').count(), 0);
    assert.equal(
      (await thoughtGroup.locator('.conversation-trace-steps .tool-activity').count()) >= 2,
      true,
    );
    await thoughtToggle.click();
    await thoughts.last().waitFor({ state: 'hidden' });
  };
  await checkThoughts();
  phase('tool_order_verified');
  const archivedCard = page.locator('.browser-task-card[data-archived="closed"]');
  const thumbnail = await card.locator('img').getAttribute('src');
  assert.ok(thumbnail);
  const checkArchived = async () => {
    await archivedCard.locator('img').waitFor();
    assert.equal(await archivedCard.locator('img').getAttribute('src'), thumbnail);
    assert.equal(await archivedCard.locator('.browser-task-status').isVisible(), true);
    assert.equal(await archivedCard.locator('.browser-task-icon').isVisible(), false);
    assert.equal(await browserRow.isVisible(), true);
    assert.equal(await archivedCard.locator('.browser-task-screen').isVisible(), true);
    assert.equal(await browserRow.getAttribute('aria-expanded'), 'false');
    assert.equal(
      await archivedCard.locator('.browser-task-caption bdi').textContent(),
      '核对行程收藏状态',
    );
    assert.equal(await archivedCard.getAttribute('title'), '网页已关闭');
    assert.equal(await archivedCard.getAttribute('aria-controls'), null);
    assert.equal(await archivedCard.isDisabled(), true);
  };
  await card.click();
  await until(observePage, (value) => !!value?.visible, 'released_page_not_revealed');
  await page.getByRole('button', { name: /^关闭标签页：/ }).click();
  await until(observePage, (value) => value === null, 'released_page_not_closed');
  await checkArchived();
  assert.equal(await archivedCard.getAttribute('data-state'), 'completed');
  await browserRow.locator('..').screenshot({ path: join(root, 'archived.png') });
  await select('Browser B', 'browser-b');
  await select('Browser A', 'browser-a');
  await checkArchived();
  assert.equal(await archivedCard.count(), 1);
  assert.equal(await observePage(), null);
  assert.equal((await facts()).effects.length, 1);
  phase('closed_page_record_retained');
  // The development renderer can restart on a different origin. Exercise
  // receipt-only recovery without a previous window's display markers.
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith('kite.browserCards:')) localStorage.removeItem(key);
  });
  await page.reload();
  // A new renderer has its own generation. Check selection by its own
  // heading and the exact saved reply, without reusing the old IPC scope.
  await page.getByRole('button', { name: 'Browser A', exact: true }).click();
  await page.locator('.session-header').getByText('Browser A', { exact: true }).waitFor();
  await page.getByText('BACKGROUND MARKER COMPLETE', { exact: true }).waitFor();
  await checkArchived();
  assert.equal(await archivedCard.count(), 1);
  assert.equal(await archivedCard.getAttribute('data-state'), 'completed');
  if ((await summary.getAttribute('aria-expanded')) !== 'true') await summary.click();
  await rows.filter({ hasText: '行程备注.txt' }).waitFor();
  assert.equal(await rows.count(), 5);
  await checkThoughts();
  await turn.screenshot({ path: join(root, 'tool-order-reloaded.png'), scale: 'css' });
  assert.equal(await observePage(), null);
  assert.equal(await dock.getAttribute('aria-expanded'), 'false');
  assert.deepEqual((await facts()).requests, terminal.requests);
  assert.equal((await facts()).effects.length, 1);
  await browserRow.locator('..').screenshot({ path: join(root, 'archived-reloaded.png') });
  phase('closed_page_history_verified');
  await quit();
  app = await launch('cold-profile');
  const cold = await nativeRootPage(app, 15000);
  cold.setDefaultTimeout(12000);
  phase('window_ready');
  await cold.getByRole('button', { name: 'Browser A', exact: true }).click();
  await cold.getByText('BACKGROUND MARKER COMPLETE', { exact: true }).waitFor();
  const restoredCard = cold.locator('.browser-task[data-result] .browser-task-card:visible');
  const restoredImage = restoredCard.locator('img');
  await restoredImage.waitFor();
  await restoredImage.evaluate((img) => (img as HTMLImageElement).decode());
  assert.equal(await restoredImage.getAttribute('src'), thumbnail);
  assert.equal(await restoredCard.isDisabled(), true);
  assert.equal(await restoredCard.locator('.browser-task-caption').innerText(), '核对行程收藏状态');
  await cold
    .locator(
      '.browser-task-heading:visible, .browser-task > .conversation-trace > .conversation-trace-trigger:visible',
    )
    .click();
  await cold
    .locator('.browser-task-steps li, .browser-task .conversation-trace-steps > *')
    .first()
    .waitFor();
  assert.equal(await observePage(), null);
  assert.deepEqual(await facts(), terminal);
  await restoredCard.screenshot({ path: join(root, 'archived-restarted.png') });
  phase('restart_thumbnail_verified');
  writeFileSync(
    join(root, 'browser-background-evidence.json'),
    JSON.stringify(
      {
        stamps,
        initialLayout,
        narrow,
        finalLayout,
        runningReturn,
        completedReturn,
        completedPixels,

        order,
        terminal,
        original,
        resumed,
        hidden,
        finishedHidden,
        restored,
        audit,
        transitions,
        statuses,
        statusAudit,
        manual,
        actionPoint,
        location,

        favicon,
        gap,
      },
      null,
      2,
    ),
  );
  for (const samples of [runningReturn, completedReturn]) {
    assert.equal(samples.length, 1);
    assert.match(samples[0]!, /^retained\/same-card\/same-image\/decoded\/same-source\//);
  }
} catch (error) {
  console.error('browser_background_failure', stamps.at(-1)?.phase, error);
  console.error('browser_background_last_facts', await facts().catch(() => null));
  const page = await nativeRootPage(app, 100).catch(() => null);
  if (page) {
    await page
      .screenshot({ path: join(root, 'browser-background-failure.png'), timeout: 2000 })
      .catch(() => {});
  }
  throw error;
} finally {
  phase('quit');
  await quit();
}
