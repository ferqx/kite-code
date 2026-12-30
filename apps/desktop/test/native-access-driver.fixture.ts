import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { _electron as Launcher } from 'playwright';
import type { NativeState } from '../src/native-bridge';
import { nativeRootPage } from './native-root-page.fixture';

const [root, outdir, executablePath, ownerPackage, a, route, b] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];
const { _electron } = createRequire(ownerPackage)('playwright') as { _electron: typeof Launcher };
const app = await _electron.launch({
  executablePath,
  args: [outdir, '--user-data-dir=' + join(root, 'profile')],
  cwd: outdir,
  env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
});
try {
  const page = await nativeRootPage(app, 15000);
  page.setDefaultTimeout(15000);
  async function choose(name: string) {
    await page
      .getByRole('navigation', { name: '当前项目会话' })
      .getByRole('button', { name, exact: true })
      .click();
    await page.locator('.session-header').getByText(name, { exact: true }).waitFor();
    await page.waitForFunction(
      async (id) => {
        const s = (await window.kiteNative!.request({
          method: 'state',
          generation: 1,
        })) as NativeState;
        return s.selection?.session.id === id && s.selection.permissions?.trust.trusted === true;
      },
      name === 'Access A' ? 'access' : 'other',
    );
    const trigger = page.locator('[data-model-picker] [data-model-trigger]').first();
    await trigger.click();
    const popup = page.getByRole('dialog', { name: '模型与思考程度', exact: true });
    await popup
      .getByRole('group', { name: /^OpenAI$/i })
      .getByRole('option', { name: '选择模型 ' + route, exact: true })
      .click();
    await page.keyboard.press('Escape');
    assert.match((await trigger.innerText()).trim(), /^gpt-6-luna\s+中$/);
    await page.mouse.move(5, 5);
    const perm = page.locator('[data-permission-trigger]').first();
    await perm.filter({ hasText: '工作区内修改' }).waitFor();
  }
  const recoveryOnly = process.argv.includes('--site-recovery');
  await choose(recoveryOnly ? 'Access B' : 'Access A');
  console.error('browser_background_phase window_ready');
  const draft = page.getByRole('textbox', { name: '当前会话私有草稿' });
  const send = page.getByRole('button', { name: '发送明确的新轮次' });
  const stop = page.getByRole('button', { name: '停止任务', exact: true });
  const site =
    '只用 browser_execute，逐个用 browser.open 打开这些受控本机测试页并返回各页标题，不要使用其他工具：';
  const calc =
    '只用 computer_execute 指定 app 为 Calculator，实际重新执行 return await computer.status()，报告当前 accessibility 的值（denied 也是有效结果），不做其他操作。';
  let seq = 0;
  const expected: Record<string, string[]> = {
    calc: ['Calculator'],
    sites: [a, b],
    again: [],
    appB: ['TextEdit'],
    child: [],
    deny: [a],
    recover: [a],
    denyApp: ['Calculator'],
    retryApp: ['Calculator'],
  };
  async function run(id: string, task: string, deny = false) {
    console.error('start', id);
    const finals = page.locator('.agent-turn-final');
    const before = await finals.count();
    await draft.fill(task + ' 如工具不可用或被拒绝则直接说明并停止。');
    await send.click();
    if (!seq) console.error('browser_background_phase sent_a');
    const start = Date.now();
    const targets = [...expected[id]!];
    let previous = '',
      started = false;
    while (Date.now() - start < 150000) {
      await page.waitForTimeout(180);
      const busy = await stop.isVisible();
      started ||= busy;
      const card = page.locator('.tool-approval-form:visible').first();
      const state = JSON.stringify([
        busy,
        await card.count(),
        await page.locator('.agent-turn-final').count(),
        await page.locator('.browser-task-card:visible').count(),
        await draft.count(),
      ]);
      if (state !== previous) {
        console.error(id, busy, state.replace(/\s+/g, ' ').slice(-260));
        previous = state;
      }
      if (await card.isVisible()) {
        const target = await card.locator('h3 bdi').innerText({ timeout: 2500 });
        const buttons = await card.locator('.approval-actions button').allInnerTexts();
        console.error('card', id, target, buttons);
        assert.equal(target, targets.shift(), 'product_failure: ' + id + ' unexpected approval');
        assert.deepEqual(buttons, [
          '拒绝',
          target.startsWith('http') ? '允许访问此网站' : '允许操作此应用',
        ]);
        await page.screenshot({ path: join(root, id + seq++ + '.png'), scale: 'css' });
        await card.getByRole('button', { name: buttons[deny ? 0 : 1]!, exact: true }).click();
        await page.waitForTimeout(400);
        continue;
      }
      if (!busy && started && (await finals.count()) > before && !(await card.isVisible())) {
        const terminal = await page.evaluate(async () => {
          const state = (await window.kiteNative!.request({
            method: 'state',
            generation: 1,
          })) as NativeState;
          return state.selection?.runs.length && !state.selection.runs.some((run) => run.isActive);
        });
        if (!terminal) continue;
        await page.waitForTimeout(id === 'child' ? 4000 : 900);
        if (!(await stop.isVisible()) && !(await card.isVisible())) {
          // Missing UI alone cannot distinguish a skipped tool from a missing prompt.
          if (targets.length) console.error('pending_evidence', id, 'missing prompt');
          console.error('done', id);
          await page.screenshot({ path: join(root, id + '-finished.png'), scale: 'css' });
          return;
        }
      }
    }
    throw Error('incomplete: timeout_' + id);
  }

  if (!recoveryOnly) {
    await run('calc', calc);
    await run('sites', site + a + '/one、' + a + '/two、' + b + '/three、' + a + '/four');
    await run('again', calc);
    await run('appB', calc.replace('Calculator', 'TextEdit'));
    await run(
      'child',
      '请使用 spawn_agent 创建两个 general 直接子 Agent 并等它们完成，需要实际发起只读状态查询，即使以前辅助功能不可用也要查看本次实时状态。不要自己执行。第一个任务：' +
        site +
        a +
        '/child。第二个任务：' +
        calc,
    );
    await choose('Access B');
  }
  await run('deny', site + a + '/denied', true);
  await run(
    'recover',
    '新任务：请使用内置浏览器 browser_execute 打开本地测试页 ' +
      a +
      '/recovered 并报告标题。只读取本页。',
  );
  if (!recoveryOnly) {
    await run('denyApp', calc, true);
    await run(
      'retryApp',
      '上次我拒绝了计算器的状态查询，现在我改变决定。这是独立的新任务，请重新发起一次授权申请并等我确认，查询此刻的状态。' +
        calc,
    );
  }
} finally {
  await app.close();
}
