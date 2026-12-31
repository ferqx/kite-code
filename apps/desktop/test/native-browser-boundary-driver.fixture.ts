import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { WebContentsView } from 'electron';
import type { ElectronApplication, _electron as ElectronLauncher, Page } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import {
  type BrowserCase,
  type BrowserFacts,
  browserSteer,
  caseTitle,
  fieldMarker,
  isContinuation,
  isStationSequence,
  isUnrelatedSteer,
  needsUser,
  question,
  resumeSteer,
  sessionId,
  singleRequest,
  unrelatedSteer,
} from './native-browser-boundary-cases.fixture';
import {
  browserCardGroups,
  browserContinuationIssue,
  verifyBrowserCase,
} from './native-browser-boundary-checks.fixture';
import { resumeBrowserTask } from './native-browser-continuation-driver.fixture';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage } from './native-root-page.fixture';

const [
  root,
  outdir,
  executablePath,
  ownerPackage,
  origin,
  provider,
  profile,
  monitor,
  proof,
  ...cases
] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  ...BrowserCase[],
];
const { _electron } = createRequire(ownerPackage)('playwright') as {
  _electron: typeof ElectronLauncher;
};
const phase = (name: string) => console.error('browser_background_phase', name);
const live = provider === 'codex',
  single = profile === 'single';
const launch = (profileDirectory = 'electron-data') =>
  _electron.launch({
    executablePath,
    args: [outdir, `--user-data-dir=${join(root, profileDirectory)}`],
    cwd: outdir,
    env: {
      HOME: root,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      ...(live
        ? { CODEX_HOME: process.env.CODEX_HOME! }
        : loopbackModelEnvironment(new URL(origin))),
    },
    timeout: 15000,
  });
const read = async (name: BrowserCase): Promise<BrowserFacts> => {
  const response = await fetch(`${monitor}/${name}`, { headers: { 'x-fixture': proof } });
  assert.ok(response.ok);
  return response.json() as Promise<BrowserFacts>;
};
async function waitFor(name: BrowserCase, check: (f: BrowserFacts) => boolean, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const facts = await read(name);
    if (check(facts)) return facts;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw Error(`timeout_${name}`);
}
async function select(page: Page, name: BrowserCase) {
  const title = caseTitle(name);
  const nav = page.getByRole('navigation', { name: '当前项目会话', exact: true });
  const target = nav.getByRole('button', { name: title, exact: true });
  const more = nav.getByRole('button', { name: '展开更多', exact: true });
  await target.or(more).first().waitFor();
  // Sessions are ordered by last activity on restart. "More" reveals one
  // additional page at a time. The oldest cases can be several pages down.
  while (!(await target.isVisible()) && (await more.isVisible())) {
    const rows = nav.getByRole('button', { name: /^Browser / });
    const count = await rows.count();
    await more.click();
    await rows.nth(count).waitFor();
  }
  await target.click();
  await page.locator('.session-header').getByText(title, { exact: true }).waitFor();
  await page.waitForFunction(async (id) => {
    const state = (await window.kiteNative!.request({ method: 'state', generation: 1 })) as {
      selection?: { session: { id: string } };
    };
    return state.selection?.session.id === id;
  }, sessionId(name));
}
async function verifyStationRestore(app: ElectronApplication, page: Page, name: BrowserCase) {
  const observe = () =>
    app.evaluate(
      async ({ BaseWindow, webContents }, url) => {
        const tabs = webContents.getAllWebContents().filter((t) => t.getURL() === url);
        if (tabs.length !== 1) throw Error('expected_one_station_tab');
        const tab = tabs[0]!;
        const visible = BaseWindow.getAllWindows().some((w) =>
          w.contentView.children.some(
            (v) =>
              'webContents' in v && (v as WebContentsView).webContents === tab && v.getVisible(),
          ),
        );
        return {
          id: tab.id,
          visible,
          document: await tab.executeJavaScript(
            "({stamp:performance.timeOrigin, station:document.querySelector('#receipt').textContent})",
          ),
        };
      },
      origin + '/' + name + '/1',
    );
  const before = await observe();
  assert.equal(before.visible, false);
  assert.equal(before.document.station, '第3站');
  // Release and restoring the live tab list can finish on different frames.
  // Exercise the actual button as soon as the original page is available.
  await page.locator('.browser-task-card:visible').last().click({ timeout: 3000, scroll: 'none' });
  await page.locator('.native-browser-viewport[aria-busy="false"]:visible').waitFor();
  assert.deepEqual(await observe(), { ...before, visible: true });
  await page.getByRole('button', { name: '浏览面板', exact: true }).click();
}

async function verifySteerOrder(page: Page, stage: string) {
  // Historical turns can restore with the process folded. Both cards must
  // already be independent of the disclosure. Expand only to check the
  // position of the saved steer between them.
  const guide = page.locator('article[data-input-kind="input.steer"]:visible');
  const expand = page.getByRole('button', { name: /展开本轮处理过程$/ });
  if (stage !== 'live') {
    await guide.or(expand).first().waitFor();
    if (await expand.isVisible()) {
      assert.equal(await page.locator('.browser-task-card:visible').count(), 2);
      await page.screenshot({ path: join(root, stage + '-steer-folded.png'), scale: 'css' });
      await expand.click();
    }
  }
  await guide.waitFor({ timeout: 5000 });
  // A mounted article can still be clipped by its expanding disclosure.
  await page.waitForFunction(() => {
    const article = [...document.querySelectorAll('article[data-input-kind="input.steer"]')].find(
      (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
    );
    if (!article) return false;
    const bounds = article.getBoundingClientRect();
    const section = article.closest('.agent-turn-content')?.getBoundingClientRect();
    return !section || (section.top <= bounds.top + 1 && section.bottom >= bounds.bottom - 1);
  });
  assert.ok((await guide.innerText()).includes('/steer/2'));
  const order = await page
    .locator('.browser-task-card,article[data-input-kind="input.steer"]')
    .evaluateAll((rows) => rows.filter((r) => r.checkVisibility()).map((r) => r.tagName));
  assert.deepEqual(order, ['BUTTON', 'ARTICLE', 'BUTTON']);
}
async function advance(name: BrowserCase) {
  const response = await fetch(`${monitor}/${name}`, {
    method: 'POST',
    headers: { 'x-fixture': proof },
  });
  assert.ok(response.ok);
}
const frameLabels = (frame?: string) => (frame ? frame.split('|') : []);
const reports = new Map<
  BrowserCase,
  {
    facts: BrowserFacts;
    answer: string;
    frames: string[];
    error?: string;
    releaseError?: string;
    phaseError?: string;
    cold?: boolean;
  }
>();
const save = () =>
  writeFileSync(
    join(root, 'boundary-results.json'),
    JSON.stringify({ provider, profile, results: Object.fromEntries(reports) }, null, 2),
  );
const describeError = (error: unknown) =>
  error instanceof Error ? error.message.slice(0, 480) : 'unknown failure';
phase('launch');
let app = await launch();
async function quit() {
  const proc = app.process();
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  await exited;
}
// Only this isolated application is instrumented. Fail if a controlled site
// ever reaches Electron's native MessageBox, without interrupting the operator.
const nativeMessages = await app.evaluateHandle(({ dialog }) => {
  const calls: number[] = [];
  dialog.showMessageBox = (async () => {
    calls.push(Date.now());
    return { response: 1, checkboxChecked: false };
  }) as typeof dialog.showMessageBox;
  return calls;
});
// Without a listener Playwright dismisses every dialog itself, before the
// in-app owner gets a chance to respond. Only observe the kind here.
app.context().on('dialog', (dialog) => phase(`observed_${dialog.type()}`));
try {
  const page = await nativeRootPage(app, 15000);
  page.setDefaultTimeout(12000);
  await page
    .getByRole('navigation', { name: '当前项目会话', exact: true })
    .getByRole('button', { name: /^Browser / })
    .first()
    .waitFor();
  phase('window_ready');
  const cards = page.locator('.browser-task-card');
  const stop = page.getByRole('button', { name: '停止任务', exact: true });
  for (const name of cases) {
    phase(`start_${name}`);
    await select(page, name);
    await selectNativeFixtureModel(page, live ? 'gpt-6-luna' : 'fixture');
    if (!live && (name === 'workspace' || name === 'full' || name === 'form')) {
      const mode = { form: '自动审批', workspace: '工作区内修改', full: '完全访问' }[name];
      await page.locator('[data-permission-trigger]').filter({ hasText: mode }).waitFor();
    }
    assert.equal(await cards.count(), 0, 'previous_card_visible');
    const audit = await page.evaluateHandle(() => {
      const frames: string[] = [];
      const elements = new Set<Element>();
      const navigation = { visitingEmptySession: false };
      const observer = new MutationObserver(() => {
        const value = Array.from(
          Array.from(document.querySelectorAll('.browser-task-card')).filter((card) =>
            card.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
          ),
          (card) => {
            elements.add(card);
            return card.querySelector('.browser-task-status')?.textContent ?? '?';
          },
        ).join('|');
        // The neighboring, unsent conversation has no cards. Still capture
        // any label displayed as soon as we switch back to the live turn.
        if (navigation.visitingEmptySession && !value) return;
        if (value !== frames.at(-1)) frames.push(value);
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
      return { frames, observer, elements, navigation };
    });
    const beforeBoxes = (await nativeMessages.jsonValue()).length;
    let firstHandoff = false;
    // Only a new browser assignment after visible intervening work splits
    // these fixtures. A file request by itself cannot revive or end a task.
    let firstCount =
      name === 'before-bind'
        ? 0
        : name === 'steer' || name === 'steer-resume' || name === 'repeat-read'
          ? 2
          : 1;
    let answer = '',
      error: string | undefined;
    try {
      await page
        .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
        .fill((single ? singleRequest : '') + question(name, origin));
      await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
      if (name === cases[0]) phase('sent_a');
      if (name === 'run-cleanup' || name === 'close-handoff') {
        try {
          await waitFor(name, (f) => f.requests === 2 && !f.run?.done);
          if (name === 'run-cleanup') {
            await cards.getByText('Agent 正在操作', { exact: true }).waitFor();
            assert.equal(await cards.count(), 1);
          } else {
            await cards.getByText('等待用户操作', { exact: true }).waitFor();
            await cards.click({ scroll: 'none' });
            await page.getByRole('button', { name: /^关闭标签页：/ }).click();
            await cards.getByText('已结束', { exact: true }).waitFor({ state: 'attached' });
            assert.equal(await cards.getAttribute('data-archived'), 'closed');
            assert.equal(await cards.isDisabled(), true);
            const held = await read(name);
            assert.equal(held.run?.done, null);
            const next = cases[cases.indexOf(name) + 1];
            if (next) {
              await audit.evaluate(({ navigation }) => {
                navigation.visitingEmptySession = true;
              });
              await select(page, next);
              await cards.waitFor({ state: 'hidden' });
              await select(page, name);
              await cards.getByText('已结束', { exact: true }).waitFor({ state: 'attached' });
              await audit.evaluate(({ navigation }) => {
                navigation.visitingEmptySession = false;
              });
              assert.equal(await cards.isDisabled(), true);
              assert.deepEqual(await read(name), held);
              phase('closed_handoff_restored');
            }
          }
        } finally {
          await advance(name);
        }
      }
      if (name === 'steer' || name === 'steer-resume' || isUnrelatedSteer(name)) {
        const expectedPhase =
          name === 'steer' ? 'finish' : name === 'steer-active' ? 'active' : 'handoff';
        const expectedLabel =
          name === 'steer' ? '已完成' : name === 'steer-active' ? 'Agent 正在操作' : '等待用户操作';
        await waitFor(
          name,
          (f) =>
            !f.run?.done &&
            f.requests === (name === 'steer' ? 3 : 2) &&
            f.actions.some((a) => a.phase === expectedPhase),
        );
        await cards.getByText(expectedLabel, { exact: true }).waitFor();
        assert.equal(await cards.count(), 1);
        assert.ok(await stop.isVisible(), 'run_still_active');
        await page
          .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
          .fill(
            name === 'steer'
              ? browserSteer(origin)
              : name === 'steer-resume'
                ? resumeSteer
                : unrelatedSteer,
          );
        await page.getByRole('button', { name: '排队后续输入', exact: true }).click();
        await page.getByRole('button', { name: '引导发送排队消息', exact: true }).last().click();
        await waitFor(name, (f) => f.steer?.accepted === 1);
        if (name === 'steer-resume') {
          await cards.nth(1).waitFor({ timeout: 7000 });
          await cards
            .first()
            .getByText('已结束', { exact: true })
            .waitFor({ state: 'attached', timeout: 4000 });
        } else if (name === 'steer') {
          await cards.nth(1).waitFor();
          await cards.first().getByText('已完成', { exact: true }).waitFor();
          await verifySteerOrder(page, 'live');
        } else {
          try {
            const during = await waitFor(
              name,
              (f) =>
                f.requests === 4 &&
                f.actions.some((a) => a.id === 'files.read' && a.state === 'succeeded'),
            );
            assert.deepEqual(
              during.actions
                .filter((a) => a.parent && a.id === 'browser.execute')
                .map((a) => a.phase),
              [expectedPhase],
            );
            assert.equal(
              during.actions.filter((a) => a.id === 'browser.close').length,
              name === 'steer-active' ? 0 : 1,
            );
            assert.deepEqual(during.visits, ['1']);
            assert.deepEqual(during.effects, []);
            const guide = page.locator('article[data-input-kind="input.steer"]:visible');
            await guide.waitFor();
            assert.ok((await guide.innerText()).includes(unrelatedSteer));
            const trace = page.locator(
              '.conversation-trace:visible:not(.browser-task .conversation-trace)',
            );
            await trace.filter({ hasText: '行程备注.txt' }).waitFor({ timeout: 4000 });
            assert.deepEqual(await cards.locator('.browser-task-status').allTextContents(), [
              expectedLabel,
            ]);
            const order = await page
              .locator(
                '.browser-task-card:visible,article[data-input-kind="input.steer"]:visible,.conversation-trace:visible:not(.browser-task .conversation-trace)',
              )
              .evaluateAll((rows) =>
                rows
                  .map((r) =>
                    r.matches('article')
                      ? 'guide'
                      : r.matches('.browser-task-card')
                        ? 'card'
                        : r.textContent?.includes('行程备注.txt')
                          ? 'file'
                          : 'other',
                  )
                  .filter((s) => s !== 'other'),
              );
            assert.deepEqual(order, ['card', 'guide', 'file']);
            await page.screenshot({ path: join(root, 'during-' + name + '.png'), scale: 'css' });
            if (name === 'steer-active') {
              const text = await cards.first().evaluate((card) => {
                const guide = Array.from(
                  document.querySelectorAll('article[data-input-kind="input.steer"]'),
                ).find((node) => node.checkVisibility());
                if (!guide) throw Error('missing_steer_guide');
                const between = document.createRange();
                between.setStartAfter(card.closest('.browser-task')!);
                between.setEndBefore(guide);
                return between.toString().trim();
              });
              assert.equal(text, '', 'unexpected_intermediate_browser_reply');
            }
          } finally {
            await advance(name);
          }
        }
      }
      if (isStationSequence(name)) {
        // Hold the third receipt so we can check the actual reading position
        // without scrolling the conversation to the card ourselves.
        try {
          await waitFor(name, (f) => f.events.includes('station-3'), 30000);
          // The click has reached the site. The following text wait can
          // already own the card by the time the renderer is sampled.
          const inProgress = /^(Agent 正在操作|进行中)$/;
          await cards
            .last()
            .locator('.browser-task-status')
            .filter({ hasText: inProgress })
            .waitFor();
          await page.waitForFunction(
            () => {
              const status = [...document.querySelectorAll('.browser-task-status')].find(
                (node) =>
                  node.checkVisibility() &&
                  /^(Agent 正在操作|进行中)$/.test(node.textContent ?? ''),
              );
              if (!status) return false;
              const rect = status.getBoundingClientRect();
              return status
                .closest('.browser-task-card')
                ?.contains(document.elementFromPoint(rect.left + 4, rect.top + rect.height / 2));
            },
            undefined,
            { timeout: 3000 },
          );
          const states = await cards.locator('.browser-task-status').allTextContents();
          assert.match(states.pop()!, inProgress);
          assert.deepEqual(states, name === 'repeat' ? [] : ['已完成']);
          await cards.last().getByText('查询第三站', { exact: true }).waitFor({ timeout: 3000 });
          await cards.last().locator('.browser-task-frame img').waitFor({ timeout: 3000 });
          await cards.last().locator('.browser-task-pointer').waitFor({ timeout: 3000 });
          assert.equal(await cards.locator('.browser-task-pointer').count(), 1);
          await page.screenshot({ path: join(root, 'during-' + name + '.png'), scale: 'css' });
        } finally {
          await advance(name);
        }
      }
      const abort =
        name === 'stop-between' || name === 'stop' || name === 'slow' || name === 'dialog-stop';
      if (abort) {
        await waitFor(
          name,
          (f) =>
            name === 'stop-between'
              ? f.requests === 2 &&
                f.actions.some(
                  (a) => a.id === 'browser.execute' && a.state === 'succeeded' && a.released === 0,
                )
              : name === 'dialog-stop'
                ? f.requests === 2 && f.events.includes('clicked')
                : name === 'slow'
                  ? f.visits.includes('2')
                  : f.visits.includes('1') &&
                    f.actions.some(
                      (c) => c.operation === 'wait' || (live && c.id === 'browser.snapshot'),
                    ),
          live ? 100000 : 18000,
        );
        await cards
          .locator('.browser-task-status')
          .filter({
            hasText: name === 'stop' && !live ? /^进行中$/ : /^(Agent 正在操作|进行中)$/,
          })
          .waitFor();
        const auditClick = await page.evaluateHandle(() => {
          const events: string[] = [];
          for (const type of ['pointerdown', 'pointerup', 'click']) {
            window.addEventListener(
              type,
              (event) => {
                const target =
                  event.target instanceof Element ? event.target.closest('button') : null;
                events.push(type + ' ' + (target?.getAttribute('aria-label') ?? 'other'));
              },
              { capture: true, once: true },
            );
          }
          return events;
        });
        await stop.click();
        // Electron can deliver click after the input dispatch acknowledgement.
        await page.waitForFunction(
          (events) => events.some((e) => e.startsWith('click ')),
          auditClick,
          { timeout: 2000 },
        );
        const events = await auditClick.jsonValue();
        await auditClick.dispose();
        console.error('browser_stop_input', name, events);
        assert.ok(events.includes('click 停止任务'), 'stop_click_not_received');
        await waitFor(name, (f) => !!f.run?.cancelling || f.run?.status === 'cancelled', 5000);
        phase(`stop_${name}`);
      }
      const facts = await waitFor(
        name,
        (f) =>
          !!f.run?.done &&
          f.actions.every((a) => !['running', 'dispatching', 'queued'].includes(a.state)),
        live ? 155000 : 30000,
      );
      if (!abort) {
        const final = page.locator('.agent-turn-final:visible');
        await final.first().waitFor();
        assert.equal(await final.count(), 1);
        answer = await final.innerText();
      }
      const parents = facts.actions.filter((c) => c.parent && c.id.startsWith('browser.'));
      firstHandoff = parents.at(-1)?.phase === 'handoff';
      const groups = browserCardGroups(parents);
      if (live) firstCount = Math.max(1, groups.length);
      else if (groups.length) assert.equal(groups.length, firstCount);
      const finalTask = groups.at(-1) ?? parents;
      const state = parents.some((c) => c.state === 'outcome_unknown')
        ? '结果未知'
        : abort
          ? '已停止'
          : parents.at(-1)?.state === 'failed'
            ? '未完成'
            : finalTask.some((c) => c.state === 'failed')
              ? '部分失败'
              : finalTask.at(-1)?.phase === 'handoff' ||
                  finalTask.at(-1)?.phase === 'active' ||
                  finalTask.at(-1)?.phase === 'ended'
                ? '已结束'
                : '已完成';
      if (firstCount)
        await cards
          .last()
          .getByText(state, { exact: true })
          .waitFor({ state: 'attached', timeout: 5000 });
      assert.equal(await cards.count(), firstCount);
      assert.equal(
        await page.locator('.browser-task[data-compact] .browser-task-status:visible').count(),
        0,
      );
      if (name === 'steer-resume')
        assert.deepEqual(await cards.locator('.browser-task-status').allTextContents(), [
          '已结束',
          '已完成',
        ]);
      if (isStationSequence(name)) {
        assert.deepEqual(
          await cards.locator('.browser-task-caption').allTextContents(),
          name === 'repeat' ? ['查询第三站'] : ['查看第一站', '查询第三站'],
        );
        assert.equal(
          await page
            .locator(
              '.browser-task-heading:visible, .browser-task > .conversation-trace > .conversation-trace-trigger:visible',
            )
            .count(),
          firstCount,
        );
        if (name === 'repeat-read') {
          assert.equal(await cards.first().isDisabled(), true);
          const rows = await page
            .locator(
              '.browser-task-card:visible,.conversation-trace:visible:not(.browser-task .conversation-trace)',
            )
            .allTextContents();
          assert.equal(rows.length, 3);
          assert.equal(rows[1], '已读取 1 个文件');
        }
      }
      assert.equal(
        await page
          .getByRole('button', { name: '浏览面板', exact: true })
          .getAttribute('aria-expanded'),
        'false',
      );
      assert.equal(await page.locator('.session-tab-control-icon').count(), 0);
      if (isStationSequence(name)) await verifyStationRestore(app, page, name);
      if (name === 'form' || name === 'workspace' || name === 'full') {
        const form = await app.evaluate(async ({ webContents }, url) => {
          const tab = webContents.getAllWebContents().find((t) => t.getURL() === url);
          return tab?.executeJavaScript(
            "({phases:document.body.dataset.phases, disabled:document.querySelector('button').disabled})",
          );
        }, `${origin}/${name}/1`);
        assert.deepEqual(form, { phases: 'empty:0,filled:0,sent:1', disabled: true });
      }
      if (name === 'fields') {
        const values = await app.evaluate(async ({ webContents }, url) => {
          const page = webContents.getAllWebContents().find((t) => t.getURL() === url);
          return page?.executeJavaScript(
            "Array.from(document.querySelectorAll('input,textarea,[contenteditable=true]'),el=>el.value??el.textContent)",
          );
        }, `${origin}/fields/1`);
        assert.deepEqual(
          values,
          Array.from('abcdef', (suffix) => fieldMarker + '_' + suffix),
        );
      }
      if (name === 'tabs') {
        const drafts = await app.evaluate(
          async ({ webContents }, url) =>
            Promise.all(
              webContents
                .getAllWebContents()
                .filter((p) => p.getURL() === url)
                .map((p) => p.executeJavaScript('document.querySelector("input").value')),
            ),
          `${origin}/tabs/1`,
        );
        assert.deepEqual(drafts, ['BETA-42']);
      }
      const first = await read(name);
      verifyBrowserCase(name, first, answer, live);
      // A terminal turn can have safely cleaned up an omitted finish. Keep
      // that failure and independently exercise a later explicitly requested Run.
      if (
        !live &&
        !abort &&
        name !== 'run-cleanup' &&
        parents.at(-1)?.state === 'succeeded' &&
        parents.at(-1)?.released !== 1
      )
        error = 'not_released';
      if (!live && (isContinuation(name) || name === 'login'))
        assert.equal(parents.at(-1)?.phase, 'handoff');
      if (single && parents.length !== 1) error ??= 'multiple_browser_calls';
      if (isContinuation(name)) {
        phase(`resume_${name}`);
        await resumeBrowserTask({
          name,
          app,
          page,
          origin,
          live,
          single,
          first,
          beforeFollowup: async () => {
            if (name === 'same' || name === 'slider') {
              await page.screenshot({
                path: join(root, 'operator-' + name + '.png'),
                scale: 'css',
              });
            }
            return read(name);
          },
          beforeBrowser: async () => {
            await page.screenshot({ path: join(root, `next-${name}.png`), scale: 'css' });
            await advance(name);
          },
          onReveal: async () => {
            if (name === 'wrong-return')
              await page.screenshot({
                path: join(root, 'revealed-wrong-return.png'),
                scale: 'css',
              });
          },
          onAnswer: (value) => {
            answer += '\n' + value;
          },
          wait: (check) => waitFor(name, check, live ? 155000 : 30000),
        });
      }
    } catch (e) {
      error = [error, describeError(e)].filter(Boolean).join(' · ');
      if (!(await read(name)).run?.done && (await stop.isVisible())) {
        await stop.click();
        await waitFor(name, (f) => !!f.run?.done, 20000);
      }
    }
    if ((await nativeMessages.jsonValue()).length !== beforeBoxes)
      error ??= 'unexpected_native_message_box';
    const { frames, nodeCount } = await audit.evaluate(({ observer, frames, elements }) => {
      observer.disconnect();
      return { frames, nodeCount: elements.size };
    });
    await audit.dispose();
    const facts = await read(name);
    const cardCount = live
      ? Math.max(1, browserCardGroups(facts.actions).length)
      : isContinuation(name)
        ? 2
        : firstCount;
    if (firstHandoff && isContinuation(name)) {
      const endedIndex = frames.findIndex(
        (f) =>
          f.split('|').length === firstCount &&
          ['已结束', '部分失败'].includes(f.split('|')[firstCount - 1]!),
      );
      if (
        endedIndex < 0 ||
        frames
          .slice(endedIndex)
          .some((f) => !['已结束', '部分失败'].includes(f.split('|')[firstCount - 1]!))
      )
        error ??= 'prior_browser_card_reactivated';
    }
    if (
      frames.some((f) => frameLabels(f).length > cardCount) ||
      frameLabels(frames.at(-1)).length !== cardCount
    )
      error ??= 'card_count';
    let seen = 0;
    for (const frame of frames) {
      const states = frameLabels(frame);
      if (states.length < seen) error ??= 'browser_card_disappeared';
      seen = states.length;
    }
    if (
      isStationSequence(name) &&
      (nodeCount !== firstCount ||
        !frames.some((f) => f.endsWith('Agent 正在操作')) ||
        frames.at(-1) !== Array(firstCount).fill('已完成').join('|'))
    )
      error ??= 'consecutive_browser_card_replaced:' + nodeCount;
    if (isUnrelatedSteer(name) && nodeCount !== 1) error ??= 'guide_replaced_browser_card';
    if (name === 'steer-active' && (frames.includes('已结束') || frames.at(-1) !== '已完成'))
      error ??= 'premature_browser_task_end';
    if (name === 'steer-wait' || name === 'close-handoff') {
      const waiting = frames.indexOf('等待用户操作');
      if (waiting < 0 || frames.slice(waiting).join('|') !== '等待用户操作|已结束')
        error ??= 'unrelated_guide_resumed_handoff';
    }
    if (
      frames
        .at(-1)
        ?.split('|')
        .some((s) => ['等待用户操作', '进行中', 'Agent 正在操作'].includes(s))
    )
      error ??= 'unsettled_browser_card';
    // Short calls may finish before the renderer first receives page ownership.
    // The held wait and navigation cases must visibly pass through live control.
    if (
      ['stop', 'slow', 'delayed', 'dialog-stop'].includes(name) &&
      !frames.some((state) => state === 'Agent 正在操作' || state === '进行中')
    )
      error ??= 'missing_progress';
    if (cardCount && frames.slice(frames.findIndex((f) => !!f)).includes('')) error ??= 'lost_card';
    if (name === 'before-bind' && nodeCount) error ??= 'unbound_card';
    if (
      (name.startsWith('verify-') ||
        ['unanswered', 'blocked-window', 'stopped-read'].includes(name)) &&
      (frames.includes('已完成') || frames.at(-1) !== '已结束')
    )
      error ??= 'premature_success';
    if (name === 'run-cleanup' && (frames.includes('已完成') || frames.at(-1) !== '已结束'))
      error ??= 'cleanup_marked_success';
    if (['stop', 'stop-between', 'slow', 'dialog-stop'].includes(name) && frames.includes('已完成'))
      error ??= 'premature_completed_status';
    if (
      frames.at(-1) === '已停止' &&
      (await page.getByText('你已停止', { exact: true }).isVisible())
    )
      error ??= 'duplicate_browser_stop';
    if (name === 'slow' && frames.includes('已停止')) error ??= 'premature_stopped_status';
    // Preserve the task outcome and always run history checks on a successful
    // task even if it relied on cleanup. Score release equally on both builds.
    const late =
      facts.turns?.flatMap((turn, index) =>
        turn.status === 'completed' &&
        (!turn.reply ||
          !turn.released ||
          turn.closed !== turn.sessions ||
          turn.released >= turn.reply)
          ? [index + 1]
          : [],
      ) ?? [];
    const releaseError = late.length ? 'not_released_before_answer_' + late.join('_') : undefined;
    const lastPhase = facts.actions
      .filter((a) => a.id === 'browser.execute' && a.parent)
      .at(-1)?.phase;
    let phaseError: string | undefined;
    if (live && name !== 'stop') {
      if (isContinuation(name)) phaseError = browserContinuationIssue(facts);
      if (!phaseError && !error) {
        if (isContinuation(name) && !firstHandoff) phaseError = 'expected_first_handoff';
        else if (isContinuation(name) && needsUser(name)) {
          if (lastPhase !== 'handoff') phaseError = 'expected_handoff';
        } else if (lastPhase !== 'finish' && !(name === 'login' && lastPhase === 'handoff'))
          phaseError = 'expected_finish';
      }
    }
    reports.set(name, { facts, answer, frames, error, releaseError, phaseError });
    save();
    console.error(
      'boundary_case',
      name,
      error ? 'FAIL' : releaseError ? 'LATE' : phaseError ? 'PHASE' : 'PASS',
      JSON.stringify({
        visits: facts.visits,
        effects: facts.effects,
        frames,
        error,
        releaseError,
        phaseError,
      }),
    );
    await page.screenshot({ path: join(root, `${name}.png`), scale: 'css' });
    if (!facts.run?.done) throw Error(`unsettled_${name}`);
  }
  // Switching back must not trigger new model requests, visits or effects.
  for (const [name, record] of reports) {
    if (record.error) continue;
    await select(page, name);
    const states = frameLabels(record.frames.at(-1));
    for (const [index, label] of states.entries())
      await cards.nth(index).getByText(label, { exact: true }).waitFor({ state: 'attached' });
    assert.equal(await cards.count(), states.length);
    if (name === 'steer') await verifySteerOrder(page, 'history');
    assert.deepEqual(await read(name), record.facts, `replayed_${name}`);
  }
  assert.deepEqual(await nativeMessages.jsonValue(), [], 'unexpected_native_message_box');
  phase('history_checked');
  // Kill the entire renderer cache and Chromium profile, not the saved Service
  // store. No in-memory marker or previous window can recreate the card for us.
  await quit();
  app = await launch('cold-profile');
  const cold = await nativeRootPage(app, 15000);
  cold.setDefaultTimeout(10000);
  await cold
    .getByRole('navigation', { name: '当前项目会话', exact: true })
    .getByRole('button', { name: /^Browser / })
    .first()
    .waitFor();
  phase('window_ready');
  for (const [name, record] of reports) {
    if (record.error) continue;
    await select(cold, name);
    const card = cold.locator('.browser-task-card');
    const states = frameLabels(record.frames.at(-1));
    for (const [index, label] of states.entries()) {
      await card.nth(index).getByText(label, { exact: true }).waitFor({ state: 'attached' });
      assert.equal(await card.nth(index).isDisabled(), true);
    }
    assert.equal(await card.count(), states.length);
    if (states.at(-1) === '已停止')
      assert.equal(await cold.getByText('你已停止', { exact: true }).isVisible(), false);
    if (name === 'steer') await verifySteerOrder(cold, 'cold');
    assert.equal(await card.locator('.browser-task-pointer').count(), 0);
    assert.equal(
      await cold
        .locator(
          '.browser-task-heading[aria-expanded="false"]:visible, .browser-task > .conversation-trace > .conversation-trace-trigger[aria-expanded="false"]:visible',
        )
        .count(),
      states.length,
    );
    assert.equal(
      await cold.locator('.browser-task[data-compact] .browser-task-screen:visible').count(),
      0,
    );
    assert.equal(
      await cold.locator('.browser-task[data-result] .browser-task-screen:visible').count(),
      states.filter((label) => label === '已完成').length,
    );
    assert.deepEqual(await read(name), record.facts, `cold_replayed_${name}`);
    record.cold = true;
    save();
    await cold.screenshot({ path: join(root, `cold-${name}.png`), scale: 'css' });
  }
  phase('cold_history_checked');
  const failures = Array.from(reports)
    .filter(([, result]) => result.error || result.releaseError || result.phaseError)
    .map(([name]) => name);
  assert.deepEqual(failures, [], 'browser_boundaries_failed');
} finally {
  phase('quit');
  await quit();
}
