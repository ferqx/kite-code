import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { specialText } from './native-computer-text.fixture';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage, selectNativeFixtureSession } from './native-root-page.fixture';

const [root, outdir, executablePath, origin] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
];
const live = origin === 'gpt-6.1-terra';
const task = `请使用 computer_execute 自主操作 macOS 计算器，计算 47 + 38，从计算器窗口核实完整算式和结果。再用 computer_execute 操作文本编辑（TextEdit），在当前工作区新建并保存 result.txt。第一行写“47 + 38 = 结果”，将“结果”替换为实际显示的数字。接一个 LF 换行，之后逐字写入下列 JSON 字符串解码一次后的内容（保留字面反斜杠、单引号、双引号、真实换行、制表符和表情，末尾不再换行）：
${JSON.stringify(specialText)}
请返回文本编辑的原生保存回执，最后用文件工具读回全文逐字符核对。允许文件工具创建空文件和回读，不能直接写入正文，不要用 Shell，不要操作其他应用或已有文稿。`;
const app = await _electron.launch({
  executablePath,
  args: [outdir, `--user-data-dir=${join(root, 'user')}`],
  cwd: outdir,
  env: {
    HOME: live ? process.env.HOME! : root,
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    ...(live ? {} : loopbackModelEnvironment(new URL(origin))),
  },
});
try {
  const page = await nativeRootPage(app, 15000);
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => console.error(e.message));
  await selectNativeFixtureSession(page, 'Computer test', 'computer');
  const inspect = process.argv.includes('--inspect-results');
  const reopen = process.argv[6] === '--reopen';
  const groups = page.locator('.conversation-trace-trigger').filter({ hasText: '电脑操控 ·' });
  const collapsedSteps = page.locator('.computer-tool-trigger[aria-expanded="false"]');
  async function revealResults() {
    for (let remaining = await collapsedSteps.count(); remaining > 0; remaining--)
      await collapsedSteps.first().click();
  }
  const capture = () =>
    groups.evaluateAll((buttons) =>
      buttons.map((button) => ({
        label: button.textContent,
        open: button.getAttribute('aria-expanded') === 'true',
        steps: Array.from(
          button.parentElement!.querySelectorAll('.computer-tool-step'),
          (step) => ({
            title: step.querySelector('[data-slot="trace-title"]')?.textContent,
            observed: step.querySelector('.computer-tool-observed')?.textContent,
            log: step.querySelector('.computer-tool-log')?.textContent,
            preview: step.querySelector('.computer-tool-result')?.textContent,
          }),
        ),
      })),
    );
  let lastFrame: string | undefined;
  if (!reopen) {
    if (live) {
      const trigger = page.locator('[data-model-picker] [data-model-trigger]');
      await trigger.click();
      const popup = page.getByRole('dialog', { name: '模型与思考程度', exact: true });
      await popup.getByRole('button', { name: /^选择模型，当前/ }).click();

      await popup.getByRole('tab', { name: /^OpenAI$/i }).click();
      await popup.getByRole('option', { name: '选择模型 ' + process.argv[6], exact: true }).click();
      await page.keyboard.press('Escape');
      await popup.waitFor({ state: 'hidden' });
      assert.equal((await trigger.innerText()).trim().split('\n')[0], origin);
    } else await selectNativeFixtureModel(page, 'fixture');
    await page
      .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
      .fill(live ? task : 'KITE_NATIVE_COMPUTER 验证计算器和文本编辑');
    await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
    let previous = '',
      sawTool = false;
    for (let i = 0; i < (live ? 2400 : 600); i++) {
      if (live) {
        const frame = await capture();
        const serialized = JSON.stringify(frame);
        if (serialized !== lastFrame) {
          lastFrame = serialized;
          appendFileSync(join(root, 'live.jsonl'), `${serialized}\n`, { mode: 0o600 });
          console.log(
            'trace',
            frame.map((g) => [
              g.label,
              g.open,
              g.steps.length,
              g.steps.filter((s) => s.preview).length,
              g.steps.at(-1)?.title,
            ]),
          );
        }
        // Never click disclosures while observing a running turn. A closed row
        // is a reader choice, even while the next receipt is arriving.
      }
      const text = (await page.locator('body').innerText()).slice(-490);
      if (text !== previous) {
        console.log('frame', text);
        if (live && text.includes('发送失败')) throw Error('live_submit_failed');
        if (!live) assert(text.split('电脑操控 ·').length <= 2);
        if (text.includes('电脑操控 ·')) sawTool = true;
        if (text.includes('COMPUTER_FINISHED') && !text.includes('SAVE_UNAVAILABLE'))
          assert(sawTool);
        previous = text;
      }
      if (live && /轮次：(failed|completed|cancelled|outcome_unknown)/.test(text)) break;
      if (text.includes('COMPUTER_FINISHED') && text.includes('轮次：completed')) break;
      await page.waitForTimeout(150);
    }
    if (live) assert(previous.includes('轮次：completed'), 'live_run_incomplete');
    else if (!previous.includes('COMPUTER_FINISHED') || !previous.includes('轮次：completed'))
      throw Error('computer_run_incomplete');
  }

  if (
    !live &&
    (await page.locator('body').innerText()).includes('COMPUTER_FINISHED_SAVE_UNAVAILABLE')
  ) {
    const failure = page
      .locator('.tool-activity')
      .filter({ hasText: /失败|未完成/ })
      .first();
    await failure.waitFor();
    assert.equal(await groups.count(), 0);
    await page.screenshot({ path: join(root, 'save-unavailable.png') });
    console.log('verified independent save failure', await failure.innerText());
  } else {
    await groups.first().waitFor();
    if (reopen) await groups.filter({ hasText: 'TextEdit' }).first().waitFor();
    const initial = await capture();
    const stage = reopen ? 'reopened' : 'completed';
    writeFileSync(join(root, stage + '-default.json'), JSON.stringify(initial), { mode: 0o600 });
    await page.screenshot({ path: join(root, stage + '-default.png') });
    if (!inspect) {
      console.log(
        'passive disclosures',
        initial.map((g) => [g.label, g.open]),
      );
    } else {
      if (live) {
        for (const button of await groups.all())
          if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
        await page.waitForTimeout(450);
        if (reopen) {
          assert.equal(await page.locator('.computer-tool-result').count(), 0);
          assert.equal(
            await collapsedSteps.count(),
            await page.locator('.computer-tool-step').count(),
          );
          await page.screenshot({ path: join(root, 'reopened-steps-default.png') });
        }
        await revealResults();
        const final = await capture();
        writeFileSync(
          join(root, reopen ? 'reopened.json' : 'completed.json'),
          JSON.stringify(final),
          {
            mode: 0o600,
          },
        );

        for (const button of await groups.all()) await button.click();
      }
      const labels = await groups.allTextContents();
      console.log('computer groups', labels);
      const previews: string[] = [];
      const image = (name: string) => join(root, reopen ? 'reopened-' + name : name);
      await page.screenshot({ path: image('collapsed.png') });
      for (let index = 0; index < labels.length; index++) {
        const group = groups.nth(index);
        if ((await group.getAttribute('aria-expanded')) !== 'true') await group.click();
        const steps = group.locator('..').locator('.computer-tool-step');
        await steps.first().waitFor();
        const names = await steps.locator('[data-slot="trace-title"]').allTextContents();
        assert(
          names.every(
            (n) =>
              n.startsWith('computer_execute · ') &&
              !n.endsWith(' · Calculator') &&
              !n.endsWith(' · TextEdit'),
          ) && names.length === (await steps.count()),
        );
        assert.equal(await steps.locator('details,code').count(), 0);
        await revealResults();
        const results = await steps.locator('.computer-tool-result').allTextContents();
        assert.equal(results.length, names.length);
        assert(results.every((r) => r.trim()));
        previews.push(...results);
        const trigger = steps.first().locator('.computer-tool-trigger');
        const panel = steps.first().locator('.tool-activity-content');
        const reveal = panel.locator('.collapsible-motion-reveal');
        const settle = async () =>
          reveal.evaluate(async (el) => {
            el.getBoundingClientRect();
            await Promise.allSettled(el.getAnimations().map((a) => a.finished));
            return el.getBoundingClientRect().height;
          });
        const full = await settle();
        assert(full > 0);
        await trigger.click();
        const closing = await panel.evaluate((el) =>
          el.getAnimations().map((a) => (a as CSSAnimation).animationName),
        );
        await steps.first().locator('.computer-tool-result').waitFor({ state: 'detached' });
        assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
        assert.deepEqual(
          await steps.locator('.computer-tool-result').allTextContents(),
          results.slice(1),
        );
        await page.screenshot({ path: image(`folded-${index}.png`) });
        await trigger.press('Enter');
        const opening = await reveal.evaluate((el) =>
          el.getAnimations().map((a) => (a as CSSTransition).transitionProperty),
        );
        assert((await settle()) > 0);
        console.log('step motion', { opening, closing });
        if (!(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches))) {
          assert(closing.includes('collapsible-motion-collapse'));
          assert(opening.includes('grid-template-rows'));
        }
        await trigger.press('Enter');
        await trigger.press('Enter');
        assert((await settle()) > 0);
        assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
        assert.deepEqual(await steps.locator('.computer-tool-result').allTextContents(), results);
        await page.waitForTimeout(280);
        await group.scrollIntoViewIfNeeded();
        await page.screenshot({ path: image(`steps-${index}.png`) });
        console.log('computer steps', names);
        await steps.last().scrollIntoViewIfNeeded();
        await page.screenshot({ path: image(`results-${index}.png`) });
        for (const trigger of await steps.locator('.computer-tool-trigger').all())
          await trigger.click();
        await group.click();
        await steps.first().waitFor({ state: 'hidden' });
      }
      if (live) {
        assert(previews.some((text) => text.includes('85')));
        assert(previews.some((text) => text.includes('result.txt')));
      }
    }
  }
} finally {
  await app.close();
}
