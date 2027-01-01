import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron, type ElectronApplication, type Page } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { nativeRootPage, selectNativeFixtureSession } from './native-root-page.fixture';
import { nextNativeRun } from './native-run-state.fixture';

const [root, dir, executablePath, origin] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
];
let app: ElectronApplication | undefined, page: Page | undefined;
const samples: unknown[] = [];
async function launch() {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE',
    ),
  );
  app = await _electron.launch({
    executablePath,
    args: [dir, '--user-data-dir=' + join(root, 'electron')],
    cwd: dir,
    env: { ...env, ...loopbackModelEnvironment(new URL(origin)) },
    timeout: 25000,
  });
  page = await nativeRootPage(app, 30000);
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => console.error('renderer', e.message));
  await page.evaluate(() => {
    const gestures = { pointer: 0, wheel: 0, key: 0 };
    for (const type of ['pointerdown', 'wheel', 'keydown'] as const)
      document.addEventListener(
        type,
        (event) => {
          if (
            event.isTrusted &&
            event.target instanceof Element &&
            event.target.closest('.conversation-viewport')
          ) {
            gestures[type === 'pointerdown' ? 'pointer' : type === 'keydown' ? 'key' : 'wheel']++;
          }
        },
        { passive: true, capture: true },
      );
    Object.defineProperty(window, 'fixtureReadingGestures', { value: gestures });
  });
  await page.locator('.session-row').first().waitFor();
  await selectNativeFixtureSession(page, 'Browser form', 'form');
  await page.locator('[data-native-history-ready]').waitFor({ state: 'attached' });
  return page;
}
async function observe(p: Page, key: string) {
  const state = await p.evaluate(() => {
    const q = (selector: string) => Array.from(document.querySelectorAll(selector));
    const conversation = q('.conversation-viewport').find(
      (node) => node.getClientRects().length > 0,
    );
    if (
      /历史已完整读取至固定高水位|轮次：(completed|failed|cancelled|outcome_unknown)|后台状态：/.test(
        document.querySelector('.conversation-footer')?.textContent ?? '',
      )
    )
      throw Error('Unexpected session diagnostics in the message footer');
    const composer = document.querySelector('[contenteditable="true"][role="textbox"]');
    return {
      gestures: Reflect.get(window, 'fixtureReadingGestures'),
      top: conversation?.scrollTop,
      height: conversation?.scrollHeight,
      gap: conversation
        ? Math.round(conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight)
        : null,
      latest: q('button[aria-label="回到最新消息"]').some((x) => x.getClientRects().length > 0),
      cards: q('.browser-task-card').length,
      states: q('.browser-task-status').map((el) => el.textContent),
      buttons: q('button').filter((b) => b.getAttribute('aria-label') === '停止任务').length,
      active: document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName,
      draft: composer?.textContent?.length,
      tail: conversation?.textContent?.slice(-130),
    };
  });
  const row = JSON.stringify({ key, ...state });
  if (samples.at(-1) !== row) {
    samples.push(row);
    console.log(key, 'ui', row.slice(0, 315));
  }
  return state;
}
async function exercise(p: Page, key: string) {
  const trigger = p.locator('[data-model-picker] [data-model-trigger]');
  await trigger.waitFor();
  if (!(await trigger.innerText()).includes('fixture')) {
    await trigger.click();
    await p.getByText('fixture', { exact: true }).last().click();
    await p.keyboard.press('Escape');
  }
  const editor = p.getByRole('textbox', { name: '当前会话私有草稿', exact: true });
  await editor.fill(
    'KITE_' +
      key +
      ' 核对本地测试表单 ' +
      origin +
      (key === 'BATCH'
        ? '/batch，更新开放项目的备注，核对两个分区和两页资料，另开两个测试标签并检查原标签。'
        : key === 'WINDOW'
          ? '/independent，将样例页打开到临时独立窗口。'
          : key === 'KEEP'
            ? '/keep，验证后台计时和恢复节流。'
            : key === 'FREEZEGUARD'
              ? '/focused，尝试冻结前台页。'
              : key === 'MULTI'
                ? '/many，发送用户选取的两个样例文件。'
                : key === 'NESTED'
                  ? '/nested，向子页面填写 Hangzhou，应用一次。'
                  : key === 'DECLINE' || key === 'SITE'
                    ? '/tools，需要启用本页网站工具。用 sample_echo 提交城市 Paris，再调用并取消 sample_wait。'
                    : key === 'CLOSE'
                      ? '/links，将详情链接另开为临时页，确认后关闭临时页。'
                      : key === 'FLOW'
                        ? '/recipe，新建标签，填写 Hangzhou，应用一次并查看页面工具。'
                        : key === 'LONG'
                          ? '/tall，获取长页截图。'
                          : key === 'TYPED'
                            ? '/typing，核对编辑器输入和右键操作。'
                            : key === 'PROMPT'
                              ? '/prompt，在城市提示框中输入 Hangzhou。'
                              : key === 'BLOB'
                                ? '/blob，接收页面生成的报告。'
                                : key === 'CHILD'
                                  ? '/embedded，核对同源子框架中的表单。'
                                  : key === 'SCREEN'
                                    ? '/sheet，核对整页、标注和压缩截图。'
                                    : key === 'RECEIVE'
                                      ? '/sheet，下载报告并打印。'
                                      : key === 'SHARE' || key === 'CANCELFILE'
                                        ? '/choose，仅发送已选定的测试文件。'
                                        : key === 'GESTURE'
                                          ? '/gestures，验证移动、触摸与滑动。'
                                          : key === 'COMPARE'
                                            ? '/first 与 /second，比较两个页面。'
                                            : key === 'PROTECTED'
                                              ? '/print-change，测试打印期间变化的拒绝。'
                                              : '/form，只访问这个测试站点。') +
      (key === 'OUTPUT' ? '比较两张局部截图并将当前测试页导出 PDF。' : ''),
  );
  const run = await nextNativeRun(p, 'form');
  await p.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
  const stop = p.getByRole('button', { name: '停止任务', exact: true });
  const permit = p.getByRole('button', { name: '允许访问此网站', exact: true });
  const latest = p.getByRole('button', { name: '回到最新消息', exact: true });
  let terminal: string | undefined;
  let grants = 0,
    cancelled = false;
  const start = Date.now();
  let firstObservation = 0,
    lastObservation = 0,
    targetId: number | undefined;
  while (Date.now() - start < 35000) {
    await observe(p, key);
    if (key === 'WINDOW' || key === 'KEEP') {
      const probe = await app!.evaluate(({ webContents, BrowserWindow }, site) => {
        const pages = webContents.getAllWebContents().filter((w) => !w.isDestroyed());
        const main = pages.find((w) => w.getURL() === site + '/form');
        if (!main) return null;
        const target = pages.find(
          (w) =>
            [site + '/independent', site + '/keep'].includes(w.getURL()) &&
            BrowserWindow.fromWebContents(w) !== BrowserWindow.fromWebContents(main),
        );
        if (!target) return null;
        const host = BrowserWindow.fromWebContents(target);
        return {
          id: target.id,
          visible: host?.isVisible(),
          single: host?.contentView.children.length === 1,
          live: !target.getBackgroundThrottling(),
          original: main.getBackgroundThrottling(),
          url: target.getURL(),
        };
      }, origin);
      if (
        probe?.single &&
        probe.original &&
        (key === 'WINDOW'
          ? probe.visible && probe.url === origin + '/independent'
          : !probe.visible && probe.live && probe.url === origin + '/keep')
      ) {
        firstObservation ||= Date.now();
        lastObservation = Date.now();
        targetId ??= probe.id;
        assert.equal(probe.id, targetId);
      }
    }
    terminal = await run.terminal();
    if (
      await p.locator('.conversation').getByText('unrecognized test step', { exact: true }).count()
    )
      throw Error('unrecognized test step');
    if (await permit.isVisible()) {
      assert.equal(key, 'FORM');
      assert.equal(grants++, 0);
      assert.ok((await p.locator('body').innerText()).includes(origin));
      await permit.click();
    }
    if (key === 'STOP' && !cancelled && (await stop.isVisible()) && Date.now() - start > 1800) {
      const r = (await (await fetch(origin + '/results')).json()) as { calls: string[] };
      const watching =
        (await p.locator('.browser-task-status').allTextContents()).at(-1) === '进行中';
      if (r.calls.includes('STOP') && watching) {
        await stop.click();
        cancelled = true;
      }
    }
    if (
      terminal &&
      !(await stop.isVisible()) &&
      (cancelled ||
        (await p
          .locator('.conversation')
          .getByText('DONE_' + key, { exact: false })
          .count()))
    )
      break;
    await p.waitForTimeout(125);
  }
  assert.ok(Date.now() - start < 35000, 'timeout ' + key);
  assert.equal(terminal, key === 'STOP' ? 'cancelled' : 'completed', key);
  await latest.waitFor({ state: 'hidden', timeout: 2000 });
  await p.waitForTimeout(350);
  const settled = await observe(p, key);
  assert.ok(
    settled.gap !== null && Math.abs(settled.gap) <= 1 && !settled.latest,
    `${key} did not settle at the newest message`,
  );
  assert.equal(grants, key === 'FORM' ? 1 : 0);
  const { results, effects } = (await (await fetch(origin + '/results')).json()) as {
    results: Record<string, string>;
    effects: string[];
  };
  assert.equal(effects.length, 1, 'unexpected submit count');
  if (key === 'FORM') {
    const report = JSON.parse(results.FORM!);
    assert.equal(report.released, true);
    // The original tree includes both selectable <option> nodes.
    assert.deepEqual(
      { ...report.value, changes: undefined },
      {
        count: 1,
        testId: 'city',
        placeholder: 1,
        enabled: false,
        visible: true,
        checked: true,
        line: 'Receipt 024',
        controls: 7,
        changes: undefined,
      },
    );
    assert.ok(report.value.changes > 0);
    assert.equal(report.confirmedInputs.filter((v: string) => v === 'check').length, 1);
  } else if (key === 'STALE') assert.match(results.STALE!, /stale|fresh ref|no longer valid/i);
  else if (key === 'OUTPUT') {
    const report = JSON.parse(results.OUTPUT!);
    assert.equal(report.attachment, 'page.pdf');
    assert.equal(report.value.count, 4096);
    assert.equal(report.value.cropped, true);
    assert.ok(Number(report.value.bytes) > 512);
    assert.equal(report.confirmedInputs, undefined);
  } else if (key === 'GESTURE') {
    const report = JSON.parse(results.GESTURE!);
    assert.equal(report.value, 'Touch ends 2 starts 2 moved true swiped true');
    assert.deepEqual(report.confirmedInputs, ['pointer', 'pointer', 'pointer', 'tap']);
  } else if (key === 'CLOSE') {
    const report = JSON.parse(results.CLOSE!);
    assert.deepEqual(report.value, { closed: true });
    assert.equal(report.released, true);
    assert.deepEqual(report.confirmedInputs, ['closeTab']);
  } else if (key === 'COMPARE') {
    const report = JSON.parse(results.COMPARE!);
    assert.equal(report.value.compared, true);
    assert.equal(report.value.visual.evidenceOnly, true);
    assert.ok(report.value.visual.changedPixels > 0);
    assert.ok(report.value.visual.differenceImage);
    assert.deepEqual(report.value.added, ['Later']);
    assert.deepEqual(report.value.removed, ['Earlier']);
  } else if (key === 'WINDOW' || key === 'KEEP') {
    const report = JSON.parse(results[key]!);
    if (key === 'WINDOW') {
      assert.deepEqual(report.value, { retained: true, visible: true });
    } else {
      assert.deepEqual(report.value, ['live', 'throttled']);
    }
    assert(
      targetId !== undefined && lastObservation - firstObservation >= 400,
      'surface must remain mounted during the requested activity',
    );
    assert.equal(
      await app!.evaluate(
        ({ webContents, BrowserWindow }, { site, id }) => {
          const original = webContents
            .getAllWebContents()
            .find((w) => w.getURL() === site + '/form');
          const returned = webContents.fromId(id);
          return (
            !!original &&
            !!returned &&
            BrowserWindow.fromWebContents(returned) === BrowserWindow.fromWebContents(original) &&
            returned.getBackgroundThrottling()
          );
        },
        { site: origin, id: targetId },
      ),
      true,
    );
  } else if (key === 'FREEZEGUARD') {
    assert.match(results[key]!, /browser_page_background_required/);
    assert.match(results[key]!, /"actionExecuted":false/);
    assert.equal(
      await app!.evaluate(
        ({ webContents }, site) =>
          webContents
            .getAllWebContents()
            .find((w) => w.getURL() === site + '/focused')
            ?.executeJavaScript('!document.hidden&&document.hasFocus()'),
        origin,
      ),
      true,
    );
  } else if (key === 'BATCH') {
    const report = JSON.parse(results[key]!);
    assert.deepEqual(report.value, {
      panels: ['Panel a', 'Panel b'],
      first: 1,
      pending: 2,
      states: ['verified', 'unmatched', 'verified'],
      review: ['Posted Amber #1', 'Posted Jade #2'],
      passive: ['read', 'read'],
      repeat: 0,
      read: [1, 2],
    });
  } else if (key === 'NESTED') {
    const report = JSON.parse(results[key]!);
    assert.deepEqual(report.value, { ok: true, line: 'Nested applied once' });
  } else if (key === 'DECLINE') {
    assert.match(results[key]!, /browser_page_webmcp_denied/);
    assert.match(results[key]!, /"actionExecuted":false/);
  } else if (key === 'SITE') {
    const report = JSON.parse(results[key]!);
    const pending = JSON.parse(results.PENDING!);
    assert.equal(pending.value.echo, 'sample-ok');
    assert.equal(pending.value.status, 'pending');
    assert.deepEqual(pending.confirmedInputs, ['webMcpInvoke', 'webMcpInvoke']);
    assert.equal(report.value, 'cancelled');
    assert.deepEqual(report.confirmedInputs, ['webMcpCancel']);
    assert.equal(
      await app!.evaluate(
        ({ webContents }, site) =>
          webContents
            .getAllWebContents()
            .filter((w) => w.getURL() === site + '/tools' && w.getTitle() === 'Received Paris')
            .length,
        origin,
      ),
      1,
    );
  } else if (key === 'FLOW') {
    const report = JSON.parse(results.FLOW!);
    assert.deepEqual(report.value, { line: 'Applied once', ok: true, canInvoke: false });
    assert.deepEqual(report.confirmedInputs, ['fill', 'click']);
  } else if (key === 'LONG') {
    const report = JSON.parse(results.LONG!);
    assert.deepEqual(report.value, { height: 1920, evidence: true });
  } else if (key === 'TYPED') {
    const report = JSON.parse(results.TYPED!);
    assert.equal(report.value, 'Options opened');
    assert.deepEqual(report.confirmedInputs, ['focus', 'keyboard', 'keyboard', 'type', 'click']);
  } else if (key === 'PROMPT') {
    const report = JSON.parse(results.PROMPT!);
    assert.ok(['City saved', 'Host does not expose prompt'].includes(report.value));
    if (report.value === 'Host does not expose prompt')
      assert.deepEqual(report.confirmedInputs, ['click']);
    else assert.deepEqual(report.confirmedInputs, ['click', 'dialog']);
    assert.doesNotMatch(results.PROMPT!, /City name/);
  } else if (key === 'BLOB') {
    const report = JSON.parse(results.BLOB!);
    assert.deepEqual(report.value, { bytes: '9', done: true, name: 'download.txt' });
    assert.doesNotMatch(results.BLOB!, /blob:http|report\.txt/);
  } else if (key === 'CHILD') {
    const report = JSON.parse(results.CHILD!);
    assert.deepEqual(report.value, { checked: true, message: 'West Lake confirmed' });
    assert.deepEqual(report.confirmedInputs, [
      'frame.fill',
      'frame.type',
      'frame.check',
      'frame.click',
    ]);
  } else if (key === 'SCREEN') {
    const report = JSON.parse(results.SCREEN!);
    assert.equal(report.value.jpeg, 'image/jpeg');
    assert.equal(report.value.element, true);
    assert.ok(report.value.width > 100 && report.value.marks === 2 && report.value.proofs);
    assert.equal(report.confirmedInputs, undefined);
  } else if (key === 'RECEIVE') {
    const report = JSON.parse(results.RECEIVE!);
    assert.deepEqual(report.value, {
      bytes: '12',
      name: 'download.txt',
      done: true,
      print: 'page.pdf',
    });
    assert.equal(report.download.name, 'download.txt');
    assert.equal(report.attachment, 'page.pdf');
    assert.equal(report.confirmedInputs, undefined);
  } else if (key === 'CANCELFILE') {
    assert.match(results.CANCELFILE!, /browser_page_upload_cancelled/);
    assert.match(results.CANCELFILE!, /"actionExecuted":false/);
    assert.doesNotMatch(results.CANCELFILE!, /Approved sample|sample\.txt|dashboard|[a-z]:\\/i);
  } else if (key === 'SHARE' || key === 'MULTI') {
    const report = JSON.parse(results[key]!);
    assert.equal(report.value, 'Sample received');
    assert.deepEqual(report.confirmedInputs, ['upload']);
    assert.doesNotMatch(results[key]!, /Approved sample|Another sample|sample\.txt|second\.txt/);
  } else if (key === 'PROTECTED') {
    assert.match(results.PROTECTED!, /browser_page_pdf_blocked/);
    assert.doesNotMatch(results.PROTECTED!, /page\.pdf|temporary-fixture-only|application\/pdf/);
  } else if (key === 'STOP') assert.equal(cancelled, true);
  else assert.equal(JSON.parse(results.RESUME!).value, 'Ticket search');
}
try {
  const p = await launch();
  await exercise(p, 'FORM');
  // Only this isolated test process simulates individual user decisions.
  await app!.evaluate(
    ({ dialog }, { sample, second, site }) => {
      let siteReviews = 0;
      let picked = 0,
        reviews = 0;
      Object.defineProperty(dialog, 'showOpenDialog', {
        configurable: true,
        value: async (_owner: unknown, options: { title: string; properties?: string[] }) => {
          if (
            !options.title.includes(site) ||
            ++picked > 3 ||
            options.properties?.includes('multiSelections') !== (picked === 3)
          )
            throw Error('fixture picker scope');
          return { canceled: false, filePaths: picked === 3 ? [sample, second] : [sample] };
        },
      });
      Object.defineProperty(dialog, 'showMessageBox', {
        configurable: true,
        value: async (
          _owner: unknown,
          options: { detail: string; cancelId: number; defaultId: number; message: string },
        ) => {
          if (
            options.detail.split('\n')[0] === site &&
            options.defaultId === 0 &&
            options.cancelId === 0
          ) {
            if (
              ['在独立窗口中显示这个新标签页？', '为这个新标签页启用网站工具？'].includes(
                options.message,
              )
            )
              return { response: 1 };
            if (options.message === '允许网站执行这次操作？') {
              if (
                ++siteReviews > 3 ||
                !options.detail.includes(siteReviews === 3 ? 'sample_wait' : 'sample_echo') ||
                (siteReviews < 3 && !options.detail.includes('Paris'))
              )
                throw Error('unexpected tool confirmation');
              return { response: siteReviews === 1 ? 0 : 1 };
            }
          }
          if (
            options.message === '关闭本次任务新建的标签页？' &&
            options.detail.split('\n')[0] === site &&
            options.cancelId === 0 &&
            options.defaultId === 0
          )
            return { response: 1 };
          if (
            !options.detail.includes(site) ||
            !options.detail.includes('sample.txt') ||
            options.cancelId !== 0 ||
            ++reviews > 3 ||
            options.detail.includes('second.txt') !== (reviews === 3)
          )
            throw Error('fixture confirm scope');
          return { response: reviews === 1 ? 0 : 1 };
        },
      });
    },
    {
      sample: join(root, 'workspace', 'sample.txt'),
      second: join(root, 'workspace', 'second.txt'),
      site: origin,
    },
  );
  await exercise(p, 'WINDOW');
  await exercise(p, 'DECLINE');
  await exercise(p, 'SITE');
  await exercise(p, 'NESTED');
  await exercise(p, 'BATCH');
  await exercise(p, 'KEEP');
  await exercise(p, 'FREEZEGUARD');
  await exercise(p, 'CLOSE');
  assert.deepEqual(
    await app!.evaluate(
      ({ webContents }, site) =>
        webContents
          .getAllWebContents()
          .map((w) => w.getURL())
          .filter((s) => s === site + '/temporary' || s === site + '/links'),
      origin,
    ),
    [origin + '/links'],
  );
  await exercise(p, 'GESTURE');
  await exercise(p, 'TYPED');
  await exercise(p, 'PROMPT');
  await exercise(p, 'BLOB');
  await exercise(p, 'FLOW');
  await exercise(p, 'LONG');
  await exercise(p, 'CHILD');
  await exercise(p, 'SCREEN');
  await exercise(p, 'RECEIVE');
  await p.screenshot({ path: join(root, 'fixture-receive.png') });
  await exercise(p, 'CANCELFILE');
  await exercise(p, 'SHARE');
  await exercise(p, 'MULTI');
  await selectNativeFixtureSession(p, 'Browser other', 'other');
  await selectNativeFixtureSession(p, 'Browser form', 'form');
  await p.locator('[data-native-history-ready]').waitFor({ state: 'attached' });
  await p.locator('.conversation').getByText('DONE_MULTI', { exact: false }).first().waitFor();
  await observe(p, 'warm');
  await exercise(p, 'OUTPUT');
  await exercise(p, 'PROTECTED');
  await exercise(p, 'STALE');
  await exercise(p, 'STOP');
  await exercise(p, 'RESUME');
  await exercise(p, 'COMPARE');
  await app!.close();
  app = undefined;
  const cold = await launch();
  await cold.locator('.conversation').getByText('DONE_COMPARE', { exact: false }).first().waitFor();
  const restored = await observe(cold, 'cold');
  assert.ok(restored.gap !== null && Math.abs(restored.gap) <= 1, 'cold reading position');
  await cold.screenshot({ path: join(root, 'fixture-cold.png') });
  assert.equal(await cold.locator('[aria-label="当前会话后台状态"]').count(), 0);
  assert.equal(
    await cold.getByRole('button', { name: '回到最新消息', exact: true }).isVisible(),
    false,
  );
  console.log('windows_browser_parity_passed');
} catch (e) {
  if (page && !page.isClosed()) {
    console.log(
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(-650),
    );
    await page.screenshot({ path: join(root, 'fixture-error.png') }).catch(() => {});
  }
  throw e;
} finally {
  writeFileSync(join(root, 'observations.json'), JSON.stringify(samples));
  if (app) await app.close();
}
