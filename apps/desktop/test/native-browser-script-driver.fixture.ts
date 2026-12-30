import assert from 'node:assert/strict';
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
const live = process.argv[7] === 'codex';
const navigationOnly = process.argv[8] === 'navigation-only';
phase('launch');
const app = await _electron.launch({
  executablePath,
  args: [outdir, `--user-data-dir=${join(root, 'electron-data')}`],
  cwd: outdir,
  env: {
    HOME: root,
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    ...(live ? { CODEX_HOME: process.env.CODEX_HOME! } : loopbackModelEnvironment(new URL(origin))),
  },
  timeout: 15000,
});
type Facts = {
  effects: { at: number; receipt: string }[];
  requests: string[];
  children: {
    id: string;
    state: string;
    owner: string | null;
    existing: number;
    url: string | null;
  }[];
  runs: { id: string; status: string; completedCursor: number | null }[];
  tools: {
    adapterId: string;
    state: string;
    completedCursor: number | null;
    released: number | null;
  }[];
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
  await page.evaluate(() => {
    localStorage.setItem('kite.ui.language', 'zh-CN');
    window.dispatchEvent(new Event('kite:languagechange'));
  });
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

  const originalPage = () =>
    app.evaluate(async ({ webContents, BaseWindow }, url) => {
      const matches = webContents
        .getAllWebContents()
        .filter((contents) => contents.getURL() === url);
      if (matches.length !== 1) return null;
      const contents = matches[0]!;
      const view = BaseWindow.getAllWindows()
        .flatMap((win) => win.contentView.children)
        .find((v): v is WebContentsView => 'webContents' in v && v.webContents === contents);
      if (!view) throw Error('missing_query_view');
      return {
        id: contents.id,
        visible: view.getVisible(),
        document: await contents.executeJavaScript(
          '({created:performance.timeOrigin,result:document.querySelector("#receipt").textContent})',
        ),
      };
    }, `${origin}/query`);
  await select('Browser A', 'browser-a');
  await selectNativeFixtureModel(page, live ? 'gpt-6-luna' : 'fixture');
  const cards = page.locator('.browser-task-card:visible');
  const send = async (text: string) => {
    await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).fill(text);
    await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
  };
  const allowSite = async () => {
    const card = page.locator('.browser-site-consent:visible');
    await card.getByText(origin, { exact: true }).waitFor({ timeout: live ? 90000 : 15000 });
    await card.getByRole('button', { name: '允许访问此网站', exact: true }).click();
  };
  const done = async (count: number, answer: string) => {
    await page.getByText(answer, { exact: true }).waitFor();
    return until(
      facts,
      (v) => v.runs.length === count && v.runs.at(-1)?.status === 'completed',
      'run_incomplete',
    );
  };
  const runNavigationRace = async (runCount: number, clickCount: number) => {
    // Hook the real Electron AX response in this disposable test only. Hold
    // the old tree until the click-triggered same-origin document is ready.
    const navigationAudit = await app.evaluateHandle(({ app }, origin) => {
      const facts = { raced: 0, clicks: 0 };
      app.on('web-contents-created', (_event, contents) => {
        const send = contents.debugger.sendCommand.bind(contents.debugger);
        contents.debugger.sendCommand = async (method, params, sessionId) => {
          const value = await send(method, params, sessionId);
          if (
            method === 'Accessibility.getFullAXTree' &&
            contents.getURL() === `${origin}/nav-race` &&
            !facts.raced
          ) {
            const clicks = await contents.executeJavaScript('window.kiteRecoveryClicks || 0');
            if (clicks) {
              facts.clicks = clicks;
              facts.raced++;
              const ready = new Promise<void>((resolve) =>
                contents.once('dom-ready', () => resolve()),
              );
              await contents.executeJavaScript(
                'setTimeout(() => (location.href = "/nav-result"), 0)',
              );
              await ready;
            }
          }
          return value;
        };
      });
      return facts;
    }, origin);
    await send('SCRIPT_NAV_RECOVERY 核对跳转后的新文档');
    if (navigationOnly) await allowSite();
    const navigation = await done(runCount, '新文档结果已核实。');
    assert.deepEqual(await navigationAudit.jsonValue(), { raced: 1, clicks: 1 });
    assert.deepEqual(
      navigation.requests.filter((r) => r === '/nav-race' || r === '/nav-result'),
      ['/nav-race', '/nav-result'],
    );
    assert.equal(navigation.children.filter((c) => c.id === 'browser.click').length, clickCount);
    assert.equal(navigation.tools.at(-1)?.state, 'succeeded');
    phase('same_origin_snapshot_recovered');
  };
  const audit = await page.evaluateHandle(() => {
    const frames: string[][] = [];
    const sample = () => {
      const next = Array.from(
        document.querySelectorAll('.browser-task-card'),
        (c) => c.querySelector('.browser-task-status')?.textContent ?? '',
      );
      if (next.join('|') !== frames.at(-1)?.join('|')) frames.push(next);
    };
    const observer = new MutationObserver(sample);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    return { frames, observer };
  });
  if (navigationOnly) {
    await runNavigationRace(1, 1);
  } else if (live) {
    await send(`请用内置浏览器，在一次脚本调用中比较这两条本地周末行程。在两个标签里分别打开下面的网页，各点一次“查看路线”。展开后是一个有序列表，取每个列表末项的站名。再切回第一页，核对它仍处在展开状态并且列表内容与刚才相同。保留两个标签并交还控制。只告诉我两条路线的名称和对应的末站。只使用给出的两个网页。
第一条 ${origin}/page
第二条 ${origin}/park`);
    phase('sent_a');
    await allowSite();
    const answer = page.locator('.agent-turn-final').last();
    await answer.waitFor({ timeout: 180000 });
    const completed = await until(facts, (v) => !!v.runs[0]?.completedCursor, 'missing_terminal');
    assert.equal(completed.runs[0]?.status, 'completed');
    const content = await answer.innerText();
    assert.ok(
      content.includes('雷峰夕照') && content.includes('河渚听曲'),
      'incorrect_destinations',
    );
    const observed = await app.evaluate(async ({ webContents }, origin) => {
      const targets = webContents
        .getAllWebContents()
        .filter((tab) => ['/page', '/park'].some((path) => tab.getURL() === origin + path));
      return Promise.all(
        targets.map(async (tab) => ({
          url: tab.getURL(),
          expanded: await tab.executeJavaScript('document.querySelector("#route").ariaExpanded'),
        })),
      );
    }, origin);
    assert.deepEqual(completed.requests.slice().sort(), ['/page', '/park']);
    assert.deepEqual(
      observed.map((row) => row.expanded),
      ['true', 'true'],
    );
    assert.equal(completed.effects.length, 0);
    // The model can open both tabs first or finish reading A before opening B.
    // Every selection still needs a matching release and may only rebind an existing page.
    const leases = completed.children.filter((c) =>
      ['browser.open', 'browser.close'].includes(c.id),
    );
    const opened = leases.filter((c) => c.id === 'browser.open');
    assert.deepEqual(
      opened
        .filter((c) => !c.existing)
        .map((c) => c.url)
        .sort(),
      [origin + '/page', origin + '/park'],
    );
    assert.ok(opened.length >= 3);
    assert.equal(opened.at(-1)?.url, origin + '/page');
    assert.equal(opened.at(-1)?.existing, 1);
    assert.equal(new Set(opened.map((c) => c.owner)).size, opened.length);
    assert.ok(opened.every((c) => c.owner));
    assert.deepEqual(
      leases.map((c) => [c.id, c.owner, c.state]),
      opened.flatMap((c) => [
        ['browser.open', c.owner, 'succeeded'],
        ['browser.close', c.owner, 'succeeded'],
      ]),
    );
    await cards.getByText(/西湖漫步/).waitFor();
    const clicks = completed.children.filter((c) => c.id === 'browser.click');
    assert.deepEqual(
      clicks.map((c) => c.state),
      ['succeeded', 'succeeded'],
    );
    const attempts = completed.tools.filter((t) => t.adapterId === 'browser.execute');
    console.error(
      'codex_browser_calls',
      attempts.map((t) => t.state),
    );
    assert.deepEqual(
      attempts.map((t) => t.state),
      ['succeeded'],
    );
    assert.equal(attempts[0]?.released, 1);
    await cards.getByText('已完成', { exact: true }).waitFor();
    assert.equal(await cards.count(), 1);
    await page
      .locator('.conversation-trace-turn')
      .filter({ has: cards })
      .screenshot({ path: join(root, 'codex-result.png'), scale: 'css' });
    phase('codex_verified');
  } else {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await send('SCRIPT_FORM 在内置浏览器核对杭州路线');
    phase('sent_a');
    await allowSite();
    await until(facts, (v) => v.effects.length === 1, 'no_query');
    await cards.getByText('Agent 正在操作', { exact: true }).waitFor();
    await cards.locator('img').waitFor();
    assert.equal(
      await page
        .getByRole('button', { name: '浏览面板', exact: true })
        .getAttribute('aria-expanded'),
      'false',
    );
    await cards.screenshot({ path: join(root, 'during.png') });
    const shrink = await cards.evaluateHandle((card) => {
      const screen = card.querySelector('.browser-task-screen')!;
      const samples: number[][] = [];
      const sample = () => {
        const box = card.getBoundingClientRect();
        const image = screen.getBoundingClientRect();
        samples.push([
          box.height,
          image.width,
          box.bottom - image.bottom,
          performance.now(),
          card.getAnimations().length,
        ]);
        frame = requestAnimationFrame(sample);
      };
      let frame = 0;
      sample();
      return { samples, stop: () => cancelAnimationFrame(frame) };
    });
    await fetch(`${origin}/show-route`, { method: 'POST' });
    const pending = await until(
      facts,
      (v) => v.requests.includes('before-final'),
      'missing_result',
    );
    assert.equal(pending.runs[0]?.status, 'running');
    assert.equal(pending.runs[0]?.completedCursor, null);
    assert.equal(pending.tools.length, 1);
    assert.deepEqual(
      pending.children.filter((c) => c.id === 'browser.image').map((c) => c.state),
      ['succeeded'],
    );
    assert.equal(pending.tools[0]?.state, 'succeeded');
    assert.equal(await page.getByText('杭州路线已核实。').count(), 0);
    await cards.getByText('已完成', { exact: true }).waitFor();
    await cards.evaluate(async (node) => {
      await Promise.allSettled(
        node.getAnimations({ subtree: true }).map((animation) => animation.finished),
      );
      await new Promise(requestAnimationFrame);
    });
    const sizes = await shrink.evaluate(({ samples, stop }) => {
      stop();
      return samples;
    });
    const start = sizes[0]!,
      end = sizes.at(-1)!;
    assert.ok(
      sizes.some(
        ([height, width]) =>
          height! < start[0]! && height! > end[0]! && width! < start[1]! && width! > end[1]!,
      ),
      JSON.stringify(sizes),
    );
    assert.ok(sizes.every(([height, width, gap]) => height! > 0 && width! > 0 && gap! >= 0));
    console.error('browser_result_motion', JSON.stringify(sizes.slice(-24)));
    const original = await originalPage();
    assert.ok(original && !original.visible);
    assert.equal(original.document.result, '查询成功 · 杭州 · 西湖环线');
    await page
      .locator('.conversation-trace-turn')
      .filter({ has: cards })
      .screenshot({ path: join(root, 'released-without-final.png'), scale: 'css' });
    await cards.click();
    const shown = await until(originalPage, (v) => !!v?.visible, 'original_page_not_restored');
    assert.deepEqual(shown, { ...original, visible: true });
    assert.equal(await page.locator('.session-tab-control-icon').count(), 0);
    await fetch(`${origin}/release`, { method: 'POST' });
    await done(1, '杭州路线已核实。');
    phase('released_before_final');
    await send('SCRIPT_TABS 核对两页，选回原标签');
    const tabs = await done(2, '已核对两个标签。');
    assert.equal(tabs.tools.length, 3);
    assert.ok(
      tabs.tools.every((t) => t.adapterId === 'browser.execute' && t.state === 'succeeded'),
    );
    assert.deepEqual(
      tabs.requests.filter((r) => r.startsWith('/')),
      ['/query', '/park'],
    );
    assert.equal((await originalPage())?.id, original.id);
    assert.deepEqual((await originalPage())?.document, original.document);
    assert.equal(await cards.count(), 2);
    await cards.last().getByText('已完成', { exact: true }).waitFor();
    phase('retained_across_batches');
    await send('SCRIPT_AMBIGUOUS 检查重名目标');
    const conflict = await done(3, '目标重名，未提交。');
    assert.deepEqual(
      conflict.tools.slice(-2).map((t) => t.state),
      ['failed', 'succeeded'],
    );
    assert.equal(conflict.effects.length, 1);
    assert.equal(conflict.children.filter((c) => c.id === 'browser.click').length, 2);
    phase('ambiguous_refused');
    await send('SCRIPT_STOP 等待后提交');
    const count = conflict.children.filter((c) => c.id === 'browser.control').length;
    await until(
      facts,
      (v) => v.children.filter((c) => c.id === 'browser.control').length > count,
      'no_wait',
    );
    // Observe the real user control after this task has reached its live
    // preview. The persisted child can precede the renderer's switch to this Run.
    const active = cards.nth(3);
    await active.getByText('进行中', { exact: true }).waitFor();
    const stopButton = page.getByRole('button', { name: '停止任务', exact: true });
    const clickAudit = await page.evaluateHandle(() => {
      const events: string[] = [];
      for (const type of ['pointerdown', 'pointerup', 'click']) {
        window.addEventListener(
          type,
          (event) => {
            const el = event.target instanceof Element ? event.target.closest('button') : null;
            events.push(
              `${event.type} ${el?.getAttribute('aria-label') ?? el?.tagName ?? 'unknown'}`,
            );
          },
          { capture: true, once: true },
        );
      }
      return events;
    });
    await stopButton.click();
    const sent = await clickAudit.jsonValue();
    console.error('script_stop_input', JSON.stringify(sent));
    assert.ok(sent.includes('click 停止任务'));
    const stopped = await until(
      facts,
      (v) => v.runs.length === 4 && !!v.runs.at(-1)?.completedCursor,
      'stop_did_not_settle',
    );
    assert.equal(stopped.runs.at(-1)?.status, 'cancelled');
    assert.equal(
      stopped.children.filter((c) => c.id === 'browser.control').at(-1)?.state,
      'cancelled',
    );
    await active.getByText('已停止', { exact: true }).waitFor({ state: 'attached' });
    assert.deepEqual(
      stopped.effects.map((e) => e.receipt),
      ['杭州'],
    );
    assert.equal(stopped.children.filter((c) => c.id === 'browser.click').length, 2);
    await until(
      () => page.locator('.session-tab-control-icon').count(),
      (v) => v === 0,
      'control_after_stop',
    );
    console.error(
      'script_acceptance',
      JSON.stringify({
        states: stopped.runs.map((r) => r.status),
        effects: stopped.effects.length,
        loads: stopped.requests.filter((r) => r.startsWith('/')),
      }),
    );
    phase('stop_settled');
    await runNavigationRace(5, 3);
  }
  const frames = await audit.evaluate(({ frames, observer }) => {
    observer.disconnect();
    return frames;
  });
  console.error('script_status_frames', JSON.stringify(frames));
  if (!navigationOnly) {
    assert.ok(frames.some((f) => f[0] === 'Agent 正在操作'));
    assert.ok(frames.some((f) => f[0] === '已完成'));
  }
} catch (error) {
  console.error('scripted_browser_last_facts', await facts().catch(() => null));
  const page = await nativeRootPage(app, 500).catch(() => null);
  await page?.screenshot({ path: join(root, 'script-failure.png'), timeout: 2000 }).catch(() => {});
  throw error;
} finally {
  phase('quit');
  const exited = new Promise((resolve) => app.process().once('exit', resolve));
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  await exited;
}
