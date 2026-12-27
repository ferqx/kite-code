import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron, type Page } from 'playwright';

import { nativeRootPage } from './native-root-page.fixture';
import { promptText } from './prompt-editor-text.fixture';

async function openOriginalSession(page: Page) {
  await page
    .getByRole('navigation', { name: '当前项目会话', exact: true })
    .getByRole('button', { name: 'Native A', exact: true })
    .click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native A', { exact: true })
    .waitFor();
  await page.waitForFunction(
    () => document.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]') !== null,
  );
}

const [outdir, root, electronExecutable, control, bunExecutable] = process.argv.slice(2);
const errors: string[] = [];
let application: Awaited<ReturnType<typeof _electron.launch>> | undefined;
async function launch() {
  const app = await _electron.launch({
    timeout: 10000,
    executablePath: electronExecutable,
    args: [outdir!, `--user-data-dir=${join(root!, 'electron-data')}`],
    cwd: outdir,
    env: { HOME: root!, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
  });
  application = app;
  const page = await nativeRootPage(app, 10000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 300));
  });
  page.setDefaultTimeout(10000);
  await openOriginalSession(page);
  const summary = page.getByRole('button', { name: '隐藏会话摘要' });
  if (await summary.count()) await summary.click();
  return { app, page };
}
function servicePid(app: Awaited<ReturnType<typeof _electron.launch>>) {
  const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8' })
    .trim()
    .split('\n');
  const row = rows.find((line) => {
    const fields = line.trim().split(/\s+/);
    return Number(fields[1]) === app.process().pid && fields.slice(2).join(' ') === bunExecutable;
  });
  assert.ok(row);
  return Number(row!.trim().split(/\s+/)[0]);
}
async function quit(app: Awaited<ReturnType<typeof _electron.launch>>) {
  const pid = servicePid(app),
    exit = new Promise<void>((r) => app.process().once('exit', () => r()));
  await app.evaluate(({ app }) => app.quit());
  await exit;
  assert.throws(() => process.kill(pid, 0));
  application = undefined;
}
try {
  let { app, page } = await launch();
  assert.equal(
    await app.evaluate("typeof process.getBuiltinModule('node:sqlite').DatabaseSync"),
    'function',
  );
  let prompt = page.getByRole('textbox', { name: '当前会话私有草稿' });
  await page.locator('[data-model-trigger]').first().click();
  await page.getByRole('option').filter({ hasText: 'local' }).last().click();
  await page.keyboard.press('Escape');
  await prompt.fill('hello');
  let send = page.getByRole('button', { name: '发送明确的新轮次', exact: true });
  await send.click();
  function quoteState() {
    return page.evaluate(() => ({
      selected: getSelection()?.toString().trim(),
      highlighted: Array.from(CSS.highlights.get('kite-quotation') ?? [], (r) => r.toString()),
    }));
  }
  async function quote(comment = '') {
    const answer = page.locator('article.assistant:not(.responding) .typeset-chat').first();
    await answer.waitFor();
    await send.waitFor();
    await page.waitForTimeout(600);
    await answer.scrollIntoViewIfNeeded();
    const position = { x: 8, y: 12 };
    const paragraph = answer.locator('p').first();
    await paragraph.click({ position });
    assert.equal(await page.locator('.kite-ref-popup').count(), 0);
    const add = page.locator('.kite-ref-popup > button');
    if (!comment) {
      async function clearAtBottom(selector: string) {
        const surface = page.locator(selector).first();
        const box = (await surface.boundingBox())!;
        await surface.click({ position: { x: box.width / 2, y: box.height - 8 } });
        await add.waitFor({ state: 'detached' });
        assert.deepEqual(await quoteState(), { selected: '', highlighted: [] });
      }
      await page.locator('article.user .typeset-chat p').first().click({ position, clickCount: 3 });
      await add.waitFor();
      assert.deepEqual(await quoteState(), { selected: 'hello', highlighted: [] });
      await page.keyboard.press('Escape');
      await answer.locator('.file-link').first().click({ clickCount: 3 });
      await add.waitFor();
      await page.waitForTimeout(350);
      assert.deepEqual(await quoteState(), { selected: '文件 报告.docx 的说明', highlighted: [] });
      assert.equal(await page.getByText(/无法打开文件/).count(), 0);
      await page.keyboard.press('Escape');

      const last = answer.locator('p').last();
      const lastText = '你好！有什么需要我帮忙的？';
      await last.click({ position, clickCount: 3 });
      await add.waitFor();
      assert.deepEqual(await quoteState(), { selected: lastText, highlighted: [] });
      // The native range can include the placeholder without including it in toString().
      assert.equal(await prompt.evaluate((el) => getSelection()?.containsNode(el, true)), false);
      await clearAtBottom('.conversation-viewport');

      await prompt.fill('保留这份草稿');
      const bounds = (await last.boundingBox())!;
      await page.mouse.move(bounds.x + position.x, bounds.y + position.y);
      for (const clickCount of [1, 2, 3]) {
        await page.mouse.down({ clickCount });
        if (clickCount === 3) {
          const outsidePrompt = await prompt.evaluate(async (el) => {
            await new Promise(requestAnimationFrame);
            return !getSelection()?.containsNode(el, true);
          });
          assert.ok(outsidePrompt);
          assert.deepEqual(await quoteState(), { selected: lastText, highlighted: [] });
        }
        await page.mouse.up({ clickCount });
      }
      await add.waitFor();
      await clearAtBottom('.conversation-viewport .reading-column');
      assert.equal(await promptText(prompt), '保留这份草稿');
      await prompt.fill('');
    }
    await paragraph.click({ position, clickCount: 3 });
    await add.hover();
    const text = await paragraph.innerText();
    assert.deepEqual(await quoteState(), { selected: text, highlighted: [] });
    assert.ok(
      await add.evaluate((button) => {
        const panel = button.parentElement!;
        const outer = panel.getBoundingClientRect();
        const inner = button.getBoundingClientRect();
        return (
          inner.x === outer.x + panel.clientLeft &&
          inner.y === outer.y + panel.clientTop &&
          inner.width === panel.clientWidth &&
          inner.height === panel.clientHeight
        );
      }),
    );
    await add.click();
    const editor = page.locator('.kite-ref-popup textarea');
    await editor.waitFor();
    assert.deepEqual(await quoteState(), { selected: '', highlighted: [text] });
    if (comment) await editor.fill(comment);
    await page.locator('.kite-ref-save').click();
    await page.locator('.kite-ref-chip').waitFor();
    assert.equal(await prompt.evaluate((el) => el === document.activeElement), true);
    const badge = page.locator('.kite-ref-mark').first();
    await badge.waitFor();
    assert.deepEqual(await quoteState(), { selected: '', highlighted: [text] });
    if (!comment) {
      await paragraph.click({ position, clickCount: 3 });
      await add.waitFor();
      assert.deepEqual(await quoteState(), { selected: text, highlighted: [] });
      assert.ok(await badge.isVisible());
      await paragraph.click({ position });
      await add.waitFor({ state: 'detached' });
      assert.deepEqual(await quoteState(), { selected: '', highlighted: [text] });
    }
    // Adding the chip can resize the viewport. Compare the badge and the
    // paragraph in the same frame on both sides of the scroll adjustment.
    const placements = await paragraph.evaluate(async (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const samples = [];
      for (let i = 0; i < 3; i++) {
        if (i) await new Promise(requestAnimationFrame);
        const bounds = document.querySelector('.kite-ref-mark')!.getBoundingClientRect();
        const last = Array.from(range.getClientRects())
          .filter((r) => r.width > 0)
          .at(-1)!;
        samples.push({
          gap: bounds.left - last.right,
          offset: bounds.y + bounds.height / 2 - (last.top + last.height / 2),
        });
      }
      return samples;
    });
    for (const { gap, offset } of placements) {
      assert.ok(Math.abs(gap - 5) < 1);
      assert.ok(Math.abs(offset) < 1);
    }
    await badge.click();
    const popup = page.locator('.kite-ref-popup');
    const panel = await popup.boundingBox();
    const viewport = await page.locator('.conversation-viewport').first().boundingBox();
    assert.ok(
      panel &&
        viewport &&
        panel.x >= viewport.x &&
        panel.x + panel.width <= viewport.x + viewport.width,
    );
    await popup.locator('.kite-ref-cancel').click();
  }
  await quote();
  const chipHeight = await page
    .locator('.kite-ref-chip')
    .evaluate((el) => el.getBoundingClientRect().height);
  assert.equal(chipHeight, 32);
  assert.equal(await promptText(prompt), '');
  await send.click();
  await page.locator('.kite-ref-chip').waitFor({ state: 'detached' });
  await page.locator('article.assistant:not(.responding) .typeset-chat').nth(1).waitFor();
  assert.equal(await (await fetch(`${control}/count`)).text(), '2');
  const sent = page.locator('article.user').last();
  const sentChip = sent.locator('.message-attachments-list .reference-history');
  await sentChip.waitFor();
  await sent.hover();
  assert.equal(await sent.getByRole('button', { name: '编辑并重发' }).count(), 0);
  assert.equal(await sent.locator('.message-copy').count(), 0);
  const sentBounds = await sentChip.boundingBox();
  assert.equal(sentBounds?.height, chipHeight);
  assert.ok(sentBounds && sentBounds.width <= 160);
  assert.equal(await sent.locator('.user-message-body').isVisible(), false);
  assert.equal(await sentChip.innerText(), '1 条注释');
  const details = page.locator('.reference-history-content');
  await prompt.focus();
  await sentChip.hover();
  await details.locator('.reference-excerpt').waitFor();
  assert.equal(await prompt.evaluate((el) => el === document.activeElement), true);
  await details.hover();
  await page.waitForTimeout(300);
  assert.ok(await details.isVisible());
  await prompt.hover();
  await details.waitFor({ state: 'hidden' });
  await sentChip.hover();
  await details.waitFor();
  await sentChip.click();
  await prompt.hover();
  await page.waitForTimeout(300);
  assert.ok(await details.isVisible());
  await page.keyboard.press('Escape');
  await details.waitFor({ state: 'hidden' });
  await sentChip.press('Enter');
  await details.waitFor();
  await page.keyboard.press('Escape');
  await details.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.classList.contains('reference-history'));
  await quote('文'.repeat(100001));
  await prompt.fill('这个是什么意思');
  await send.click();
  const limit = page.getByRole('alertdialog');
  await limit.waitFor({ timeout: 5000 });
  assert.ok((await limit.innerText()).includes('100,000'));
  assert.equal(await (await fetch(`${control}/count`)).text(), '2');
  await limit.getByRole('button').click();
  await limit.waitFor({ state: 'hidden' });
  assert.equal(await promptText(prompt), '这个是什么意思');
  await page.locator('.kite-ref-mark').first().click();
  const comment = page.locator('.kite-ref-popup textarea');
  assert.equal((await comment.inputValue()).length, 100001);
  await comment.fill('长评论'.repeat(6000));
  await page.locator('.kite-ref-save').click();
  await prompt.fill('');
  await page.waitForTimeout(850);
  await page.getByRole('button', { name: 'Native B', exact: true }).first().click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native B', { exact: true })
    .waitFor();
  await page
    .locator('form.composer:not([data-session-loading="true"]) [role=textbox]:not([readonly])')
    .waitFor();
  assert.equal(await page.locator('.kite-ref-chip').count(), 0);
  await openOriginalSession(page);
  await page
    .locator('form.composer:not([data-session-loading="true"]) [role=textbox]:not([readonly])')
    .waitFor();
  await page.locator('.kite-ref-chip').waitFor();

  await quit(app);
  ({ app, page } = await launch());

  await page.locator('.kite-ref-chip').waitFor();
  prompt = page.getByRole('textbox', { name: '当前会话私有草稿' });
  assert.equal(await promptText(prompt), '');
  await page.setViewportSize({ width: 870, height: 570 });
  await page.locator('.kite-ref-chip').click();
  const mark = page.locator('.kite-ref-mark').first();
  await mark.click();
  await page
    .locator('.conversation-viewport')
    .first()
    .evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.locator('.kite-ref-popup').waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await page.locator('.kite-ref-chip').click();
  await mark.waitFor();
  await prompt.fill('这个是什么意思');
  send = page.getByRole('button', { name: '发送明确的新轮次', exact: true });
  await send.click();
  await page.locator('.kite-ref-chip').waitFor({ state: 'detached' });
  await page.locator('article.assistant:not(.responding) .typeset-chat').nth(2).waitFor();
  const finalMessage = page.locator('article.user').last();
  assert.equal(await finalMessage.locator('.prompt-comments').textContent(), '长评论'.repeat(6000));
  assert.ok(
    (await finalMessage.locator('.user-message-body').textContent())?.includes('这个是什么意思'),
  );
  await page.waitForFunction(() => {
    const el = document.querySelector('.conversation-viewport')!;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
  });
  assert.equal(await (await fetch(`${control}/count`)).text(), '3');
  // Observe every paint while the local delivery is replaced by persisted history.
  await page.setViewportSize({ width: 1100, height: 780 });
  await quote('同步评论');
  await prompt.fill('同步正文');
  const file = join(root!, 'workspace', 'sample.txt');
  const image = join(root!, 'workspace', 'sample.png');
  writeFileSync(file, 'fixture');
  await page.screenshot({ path: image, clip: { x: 10, y: 10, width: 150, height: 100 } });
  await page.locator('.composer-attach').click();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('.composer-attach-menu [role=menuitem]').first().click();
  await (await chooser).setFiles([file, image]);
  await page.locator('form .composer-attachment img').waitFor();
  await page.waitForFunction(
    () => document.querySelectorAll('form .composer-attachment').length === 2,
  );
  const frames = await page.evaluateHandle(() => {
    const image = document.querySelector<HTMLImageElement>('form .composer-attachment img')!.src;
    const count = document.querySelectorAll('article.user').length;
    let checked = 0,
      invalid = 0,
      frame = 0;
    function sample() {
      const rows = document.querySelectorAll('article.user');
      if (rows.length > count) {
        checked++;
        const row = rows[rows.length - 1]!;
        if (
          rows.length !== count + 1 ||
          row.classList.contains('unknown') ||
          !row.textContent?.includes('同步正文') ||
          !row.textContent.includes('同步评论') ||
          row.querySelectorAll('.reference-history').length !== 1 ||
          row.querySelectorAll('.composer-attachment').length !== 2 ||
          row.querySelector('img')?.src !== image ||
          document.querySelector('form .composer-attachment,form .kite-ref-chip,.kite-ref-mark') ||
          document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')?.value
        )
          invalid++;
      }
      frame = requestAnimationFrame(sample);
    }
    sample();
    return () => {
      cancelAnimationFrame(frame);
      return { checked, invalid };
    };
  });
  await send.click();
  await page.locator('article.assistant:not(.responding) .typeset-chat').nth(3).waitFor();
  await finalMessage.locator('.image-gallery-trigger img').waitFor();
  const result = await frames.evaluate((stop) => stop());
  assert.ok(result.checked > 0);
  assert.equal(result.invalid, 0);
  await frames.dispose();
  await quit(app);
  assert.deepEqual(errors, []);
} catch (error) {
  console.error(error);
  if (application) {
    console.error(
      (await (await nativeRootPage(application, 1000)).locator('body').innerText()).slice(0, 3000),
    );
    application.process().kill('SIGKILL');
  }
  process.exitCode = 1;
}
