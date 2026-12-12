import assert from 'node:assert/strict';
import path from 'node:path';
import type { Locator } from 'playwright';
import { artifact, browser, server } from './prompt-browser-session.fixture';
import { promptText } from './prompt-editor-text.fixture';
import type {} from './prompt-send-browser.fixture';

async function assertReferenceCaret(input: Locator, highlight: Locator, offset: number) {
  const fragment = await highlight.evaluate((element) => {
    const { right, top, height } = [...element.getClientRects()].at(-1)!;
    return { x: right, y: top + height / 2 };
  });
  const caret = await input.evaluate((element: HTMLTextAreaElement, point) => {
    const hit = document.caretPositionFromPoint(point.x, point.y);
    return {
      selection: [element.selectionStart, element.selectionEnd],
      offset: hit?.offset,
      x: hit?.getClientRect()?.x,
    };
  }, fragment);
  assert.deepEqual(caret.selection, [offset, offset]);
  assert.equal(caret.offset, offset);
  assert.ok(
    caret.x !== undefined && Math.abs(caret.x - fragment.x) <= 1,
    `native caret x=${caret.x} should align with the highlight text edge x=${fragment.x}`,
  );
}

export async function verifyReferences(theme: 'light' | 'dark', width: number) {
  const page = await browser.newPage({ viewport: { width, height: 720 }, colorScheme: theme });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((theme) => localStorage.setItem('kite.desktop.theme', theme), theme);
  try {
    await page.goto(new URL('?references', server.url).toString());
    const removeFixtureControls = () =>
      page
        .getByRole('navigation', { name: '隔离测试步骤' })
        .evaluate((element) => element.remove());
    await removeFixtureControls();
    const input = page.locator('textarea.prompt-editor');
    const menu = page.getByRole('listbox', { name: '引用到这条消息' });
    const options = menu.getByRole('option');
    const selected = menu.getByRole('option', { selected: true });
    const placeholder = menu.locator('.prompt-reference-placeholder');
    const highlights = page.locator('.prompt-editor-ink span');
    const ink = page.locator('.prompt-editor-ink');
    const presentation = (references: Locator) =>
      references.evaluateAll((elements) =>
        elements.map((element) => {
          const style = getComputedStyle(element);
          const { color, backgroundColor, borderRadius, boxShadow, boxDecorationBreak } = style;
          return {
            color,
            backgroundColor,
            borderRadius,
            boxShadow,
            boxDecorationBreak,
            startPadding: Number.parseFloat(
              style.getPropertyValue('--prompt-mention-padding-start'),
            ),
            endPadding: Number.parseFloat(style.getPropertyValue('--prompt-mention-padding-end')),
          };
        }),
      );
    const expectCompositionHighlights = async (
      labels: string[],
      styles: Awaited<ReturnType<typeof presentation>>,
    ) => {
      assert.deepEqual(await highlights.allTextContents(), labels);
      assert.deepEqual(await presentation(highlights), styles);
      assert.notEqual(
        await input.evaluate((element) => getComputedStyle(element).color),
        'rgba(0, 0, 0, 0)',
        'the native editor paints the composing text',
      );
      assert.equal(
        await ink.evaluate((element) => getComputedStyle(element).color),
        'rgba(0, 0, 0, 0)',
        'the overlay only adds color to references',
      );
    };
    const bareReads = (session = 'a') =>
      page.evaluate(
        (session) =>
          window.promptSendFixture.referenceReads.filter(
            ({ sessionId, query }) => sessionId === session && query === '',
          ).length,
        session,
      );
    await input.fill('@');
    await menu.waitFor();
    await placeholder.waitFor();
    assert.equal(await menu.getAttribute('aria-busy'), 'true');
    assert.deepEqual(await highlights.allTextContents(), [], 'bare @ is plain text');
    await page.waitForFunction(() => window.promptSendFixture.referenceReads.length === 1);
    await input.press('Escape');
    await menu.waitFor({ state: 'detached' });
    await input.fill('查看 ');
    const original = await input.boundingBox();
    await input.press('@');
    await menu.waitFor();
    assert.equal(await options.count(), 0, 'the reopened menu is waiting on the original read');
    await page.evaluate(() => window.promptSendFixture.resolveReferenceRead());
    await options.last().waitFor();
    assert.equal(await bareReads(), 1);
    assert.deepEqual(await options.locator('.prompt-reference-name').allTextContents(), [
      'README.md',
      'guide.md',
      'computer-use',
      'docx',
      'pdf',
      'pptx',
      'xlsx',
      'xlsx',
      'code-simplification',
      'document-before-commit',
      '文档插件',
      '日历插件',
      '资料插件',
      '团队插件',
      '项目插件',
    ]);
    assert.deepEqual(await options.locator('.prompt-reference-tag').allTextContents(), [
      'Workspace',
      '内置',
      '内置',
      '内置',
      '内置',
      '内置',
      '用户',
      '工作区',
      '工作区',
    ]);
    assert.equal(await options.nth(1).locator('small').textContent(), 'docs/guide.md');
    const panel = await menu.boundingBox();
    const composer = await input.locator('xpath=ancestor::form').boundingBox();
    assert.ok(panel && composer);
    assert.ok(panel.y >= 0 && panel.y + panel.height < composer.y);
    assert.ok(panel.x >= 0 && panel.x + panel.width <= width);
    for (const option of await options.all()) {
      const icon = await option.locator('.prompt-reference-icon svg').boundingBox();
      const row = await option.boundingBox();
      assert.equal(icon?.width, 14, 'reference icons fit their rows');
      assert.equal(icon?.height, 14);
      assert.equal(row?.height, 28);
      assert.equal(icon.y + icon.height / 2, row.y + row.height / 2);
      const tag = option.locator('.prompt-reference-tag');
      if (await tag.count()) {
        const bounds = await tag.boundingBox();
        assert.ok(bounds && bounds.x + bounds.width <= row.x + row.width);
        assert.ok(await tag.evaluate((label) => label.scrollWidth <= label.clientWidth));
      }
    }

    await input.press('ArrowUp');
    assert.match(await selected.innerText(), /项目插件/);
    assert.ok(await menu.evaluate((element) => element.scrollTop > 0));
    const lastPlugin = await selected.boundingBox();
    assert.ok(lastPlugin && lastPlugin.y + lastPlugin.height <= panel.y + panel.height);
    await menu.screenshot({ path: path.join(artifact, `reference-plugins-${theme}.png`) });
    assert.deepEqual(await input.boundingBox(), original);
    assert.equal(await input.evaluate((element) => document.activeElement === element), true);
    await input.press('ArrowDown');
    assert.match(await selected.innerText(), /README\.md/);

    const menuFrames = await menu.evaluateHandle((element) => {
      const frames: { y: number; height: number; busy: boolean }[] = [];
      const sample = () => {
        const { y, height } = element.getBoundingClientRect();
        frames.push({ y, height, busy: element.getAttribute('aria-busy') === 'true' });
        animation = requestAnimationFrame(sample);
      };
      let animation = requestAnimationFrame(sample);
      return {
        stop() {
          cancelAnimationFrame(animation);
          return frames;
        },
      };
    });
    await page.evaluate(() => window.promptSendFixture.holdReferenceRead('doc'));
    await input.pressSequentially('doc');
    await page.waitForFunction(() =>
      window.promptSendFixture.referenceReads.some(({ query }) => query === 'doc'),
    );
    await placeholder.waitFor();
    assert.deepEqual(await menu.boundingBox(), panel, 'pending results keep the full menu bounds');
    assert.equal(await options.count(), 0);
    assert.equal(await menu.getByText('暂无匹配项').count(), 0);
    const caret = await input.evaluate((element: HTMLTextAreaElement) => element.selectionStart);
    await input.press('ArrowUp');
    await input.press('Enter');
    assert.equal(await promptText(input), '查看 @doc');
    assert.equal(
      await input.evaluate((element: HTMLTextAreaElement) => element.selectionStart),
      caret,
    );

    await page.evaluate(() => window.promptSendFixture.holdReferenceRead('docx'));
    await input.press('x');
    await page.waitForFunction(() =>
      window.promptSendFixture.referenceReads.some(({ query }) => query === 'docx'),
    );
    await page.evaluate(async () => {
      window.promptSendFixture.resolveReferenceRead('doc');
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert.deepEqual(
      await menu.boundingBox(),
      panel,
      'a late prefix cannot replace the placeholder',
    );
    assert.equal(await menu.getAttribute('aria-busy'), 'true');
    assert.equal(await options.count(), 0);
    const frames = await menuFrames.evaluate((observation) => observation.stop());
    await menuFrames.dispose();
    assert.ok(frames.some(({ busy }) => busy));
    assert.ok(frames.every(({ y, height }) => y === panel.y && height === panel.height));
    await menu.screenshot({ path: path.join(artifact, `reference-pending-${theme}.png`) });
    await page.evaluate(() => window.promptSendFixture.resolveReferenceRead('docx'));
    await options.getByText('docx', { exact: true }).waitFor();
    assert.equal(await options.count(), 1);
    assert.equal(await placeholder.count(), 0);
    assert.equal(await menu.getAttribute('aria-busy'), null);
    assert.equal(await input.evaluate((element) => document.activeElement === element), true);

    await input.fill('查看 @');
    await options.getByText('guide.md', { exact: true }).waitFor();
    assert.match(await selected.innerText(), /README\.md/);
    await input.press('ArrowDown');
    assert.match(await selected.innerText(), /guide\.md/);
    assert.notEqual(
      await selected.evaluate((row) => getComputedStyle(row).backgroundColor),
      'rgba(0, 0, 0, 0)',
    );
    assert.deepEqual(await input.boundingBox(), original);
    await page.screenshot({
      path: path.join(artifact, `references-${theme}.png`),
      clip: {
        x: panel.x - 12,
        y: panel.y - 12,
        width: panel.width + 24,
        height: composer.y + composer.height - panel.y + 24,
      },
    });
    await input.press('Enter');
    await menu.waitFor({ state: 'detached' });
    assert.equal(await promptText(input), '查看 @docs/guide.md ');
    assert.equal(await input.evaluate((element) => document.activeElement === element), true);
    const file = page.locator('.prompt-inline-file');
    const referenceStart = '查看 '.length;
    const referenceEnd = '查看 @docs/guide.md'.length;
    const selection = () =>
      input.evaluate((element: HTMLTextAreaElement) => [
        element.selectionStart,
        element.selectionEnd,
      ]);
    await input.press('ArrowLeft');
    await assertReferenceCaret(input, file, referenceEnd);
    await input.press('2');
    assert.equal(await promptText(input), '查看 @docs/guide.md 2 ');
    assert.deepEqual(await highlights.allTextContents(), ['@docs/guide.md']);
    assert.equal(await menu.count(), 0);
    await input.press('ControlOrMeta+z');
    assert.equal(await promptText(input), '查看 @docs/guide.md ');
    await assertReferenceCaret(input, file, referenceEnd);
    await input.press('ArrowLeft');
    assert.deepEqual(await selection(), [referenceStart, referenceStart]);
    await input.press('ArrowRight');
    assert.deepEqual(await selection(), [referenceEnd, referenceEnd]);
    await input.press('Shift+ArrowLeft');
    assert.deepEqual(await selection(), [referenceStart, referenceEnd]);
    await input.press('Shift+ArrowRight');
    assert.deepEqual(await selection(), [referenceEnd, referenceEnd]);
    const mark = await file.boundingBox();
    assert.ok(mark);
    await page.mouse.click(mark.x + mark.width / 4, mark.y + mark.height / 2);
    assert.deepEqual(await selection(), [referenceStart, referenceStart]);
    await input.press('2');
    await input.press('3');
    assert.equal(await promptText(input), '查看 23 @docs/guide.md ');
    assert.deepEqual(await highlights.allTextContents(), ['@docs/guide.md']);
    assert.deepEqual(await selection(), [referenceStart + 2, referenceStart + 2]);
    await input.fill('查看 @docs/guide.md ');
    await input.press('ArrowLeft');
    const ime = await page.context().newCDPSession(page);
    const fileStyles = await presentation(highlights);
    await ime.send('Input.imeSetComposition', {
      text: 'zhong',
      selectionStart: 5,
      selectionEnd: 5,
    });
    assert.equal(await promptText(input), '查看 @docs/guide.md zhong ');
    await expectCompositionHighlights(['@docs/guide.md'], fileStyles);
    await ime.send('Input.insertText', { text: '中文' });
    assert.equal(await promptText(input), '查看 @docs/guide.md 中文 ');
    assert.deepEqual(await highlights.allTextContents(), ['@docs/guide.md']);
    await input.fill('查看 @docs/guide.md ');
    await input.press('ArrowLeft');
    await ime.send('Input.imeSetComposition', {
      text: 'zhong',
      selectionStart: 5,
      selectionEnd: 5,
    });
    await expectCompositionHighlights(['@docs/guide.md'], fileStyles);
    await ime.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    assert.equal(await promptText(input), '查看 @docs/guide.md ');
    assert.deepEqual(await highlights.allTextContents(), ['@docs/guide.md']);
    await input.evaluate((element: HTMLTextAreaElement) =>
      element.setSelectionRange(element.value.length, element.value.length),
    );
    await input.pressSequentially('@pdf');
    await options.getByText('pdf', { exact: true }).click();
    await input.evaluate((element: HTMLTextAreaElement) => {
      const position = element.value.indexOf('@pdf');
      element.setSelectionRange(position, position);
    });
    await input.press('Backspace');
    assert.equal(await promptText(input), '查看 @docs/guide.md@pdf ');
    assert.deepEqual(await highlights.allTextContents(), ['@docs/guide.md', '@pdf']);
    assert.equal(await menu.count(), 0);
    await input.press('ControlOrMeta+z');
    assert.equal(await promptText(input), '查看 @docs/guide.md @pdf ');
    assert.deepEqual(await highlights.allTextContents(), ['@docs/guide.md', '@pdf']);
    await input.fill('查看 @docs/guide.md ');
    await input.evaluate((element: HTMLTextAreaElement, end) => {
      element.setSelectionRange(end, end);
    }, referenceEnd);
    await input.evaluate((element) => {
      const data = new DataTransfer();
      data.setData('text/plain', '批注');
      element.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    assert.equal(await promptText(input), '查看 @docs/guide.md 批注 ');
    assert.deepEqual(await highlights.allTextContents(), ['@docs/guide.md']);
    await input.fill('查看 @docs/guide.md 再看 @missing');
    await menu.getByText('暂无匹配项').waitFor();
    assert.deepEqual(await highlights.allTextContents(), ['@docs/guide.md']);
    await input.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.equal(await promptText(input), '查看 @docs/guide.md 再看 @missing');
    await input.fill('查看 @docs/guide.md 再看 @README.md');
    await options.first().waitFor();
    assert.deepEqual(await highlights.allTextContents(), ['@docs/guide.md']);
    assert.equal(await options.count(), 1);
    await options.first().click();
    await menu.waitFor({ state: 'detached' });
    assert.equal(await promptText(input), '查看 @docs/guide.md 再看 @README.md ');
    assert.deepEqual(await highlights.allTextContents(), ['@docs/guide.md', '@README.md']);
    const secondReferenceStart = '查看 @docs/guide.md 再看 '.length;
    await input.press('ArrowLeft');
    await input.press('Backspace');
    assert.equal(await promptText(input), '查看 @docs/guide.md 再看  ');
    assert.deepEqual(await selection(), [secondReferenceStart, secondReferenceStart]);
    assert.deepEqual(await highlights.allTextContents(), ['@docs/guide.md']);
    await input.evaluate((element: HTMLTextAreaElement, start) => {
      element.setSelectionRange(start, start);
    }, referenceStart);
    await input.press('Delete');
    assert.equal(await promptText(input), '查看  再看  ');
    assert.deepEqual(await selection(), [referenceStart, referenceStart]);
    assert.deepEqual(await highlights.allTextContents(), []);
    assert.equal(await page.locator('.composer-attachment-name').count(), 0);
    assert.equal(await input.evaluate((element) => document.activeElement === element), true);

    await input.fill('先运行 @');
    await options.getByText('document-before-commit', { exact: true }).waitFor();
    const names = await options.locator('.prompt-reference-name').allTextContents();
    const skillIndex = names.indexOf('document-before-commit');
    for (let index = names.length; index > skillIndex; index--) await input.press('ArrowUp');
    await selected.getByText('document-before-commit', { exact: true }).waitFor();
    await input.press('Enter');
    await menu.waitFor({ state: 'detached' });
    assert.equal(await promptText(input), '先运行 @document-before-commit ');
    assert.deepEqual(await highlights.allTextContents(), ['@document-before-commit']);
    await input.press('End');
    await input.pressSequentially(' @xlsx');
    const personal = menu.getByRole('option', { name: /xlsx 用户/u });
    await personal.waitFor();
    assert.deepEqual(await options.locator('.prompt-reference-tag').allTextContents(), [
      '内置',
      '用户',
    ]);
    assert.deepEqual(await highlights.allTextContents(), ['@document-before-commit']);
    await menu.screenshot({ path: path.join(artifact, `reference-sources-${theme}.png`) });
    await personal.click();
    await menu.waitFor({ state: 'detached' });
    assert.equal(await promptText(input), '先运行 @document-before-commit  @xlsx ');
    assert.deepEqual(await highlights.allTextContents(), ['@document-before-commit', '@xlsx']);
    await page.waitForFunction(() =>
      window.promptSendFixture.draft('a')?.includes('（user-skill.xlsx）'),
    );
    assert.equal(await input.evaluate((element) => document.activeElement === element), true);

    await input.pressSequentially('@xlsx');
    const builtin = menu.getByRole('option', { name: /xlsx 内置/u });
    await builtin.waitFor();
    assert.deepEqual(await highlights.allTextContents(), ['@document-before-commit', '@xlsx']);
    await builtin.click();
    await menu.waitFor({ state: 'detached' });
    assert.equal(await promptText(input), '先运行 @document-before-commit  @xlsx @xlsx ');
    assert.deepEqual(await highlights.allTextContents(), [
      '@document-before-commit',
      '@xlsx',
      '@xlsx',
    ]);
    await page.waitForFunction(() =>
      window.promptSendFixture
        .draft('a')
        ?.includes('技能 "xlsx"（user-skill.xlsx）\n- 技能 "xlsx"（office.xlsx）'),
    );
    assert.equal(await page.locator('.native-toast').count(), 0);
    assert.equal(await input.evaluate((element) => document.activeElement === element), true);

    await input.pressSequentially('@docs-provider');
    await options.getByText('文档插件', { exact: true }).click();
    await menu.waitFor({ state: 'detached' });
    const draftWithPlugin = await promptText(input);
    const labels = ['@document-before-commit', '@xlsx', '@xlsx', '@文档插件'];
    assert.deepEqual(await highlights.allTextContents(), labels);
    const styles = await presentation(highlights);
    const pluginBeforeComposition = await highlights.last().boundingBox();
    assert.ok(pluginBeforeComposition);
    const postsBeforeComposition = await page.evaluate(() => window.promptSendFixture.posts.length);
    const composerForm = input.locator('xpath=ancestor::form');
    await composerForm.screenshot({ path: path.join(artifact, `reference-ready-${theme}.png`) });
    await input.evaluate((element: HTMLTextAreaElement) =>
      element.setSelectionRange(element.value.length, element.value.length),
    );
    await ime.send('Input.imeSetComposition', { text: 'zhe', selectionStart: 3, selectionEnd: 3 });
    assert.equal(await promptText(input), `${draftWithPlugin}zhe`);
    await expectCompositionHighlights(labels, styles);
    await composerForm.screenshot({
      path: path.join(artifact, `reference-composing-after-${theme}.png`),
    });
    await ime.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    assert.equal(await promptText(input), draftWithPlugin);

    await input.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(0, 0));
    for (const candidate of ['z', 'zhe', '这']) {
      await ime.send('Input.imeSetComposition', {
        text: candidate,
        selectionStart: candidate.length,
        selectionEnd: candidate.length,
      });
      assert.equal(await promptText(input), candidate + draftWithPlugin);
      await expectCompositionHighlights(labels, styles);
      assert.equal(await input.evaluate((element) => document.activeElement === element), true);
      assert.equal(await ink.textContent(), candidate + draftWithPlugin);
    }
    await composerForm.screenshot({
      path: path.join(artifact, `reference-composing-${theme}.png`),
    });
    await ime.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await ime.detach();
    assert.equal(await promptText(input), draftWithPlugin);
    assert.deepEqual(await highlights.allTextContents(), labels);
    assert.deepEqual(await presentation(highlights), styles);
    assert.deepEqual(await highlights.last().boundingBox(), pluginBeforeComposition);
    assert.equal(
      await page.evaluate(() => window.promptSendFixture.posts.length),
      postsBeforeComposition,
    );

    await page.waitForFunction(() =>
      window.promptSendFixture.draft('a')?.includes('（docs-provider）'),
    );
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    const otherDraft = '另一会话草稿';
    await page.waitForFunction((text) => {
      const editor = document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor');
      return editor && !editor.readOnly && editor.value === text;
    }, otherDraft);
    await page.evaluate(() => window.promptSendFixture.holdSelection());
    const draftFrames = await page.evaluateHandle(() => {
      const frames: { text: string; readOnly: boolean }[] = [];
      const sample = () => {
        const editor = document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor');
        if (editor) frames.push({ text: editor.value, readOnly: editor.readOnly });
        frame = requestAnimationFrame(sample);
      };
      let frame = requestAnimationFrame(sample);
      return {
        stop() {
          cancelAnimationFrame(frame);
          return frames;
        },
      };
    });
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await page.waitForFunction(() => window.promptSendFixture.selectionPending());
    assert.equal(await promptText(input), draftWithPlugin);
    assert.deepEqual(await highlights.allTextContents(), labels);
    assert.equal(await input.evaluate((element: HTMLTextAreaElement) => element.readOnly), true);
    assert.equal(await menu.count(), 0);
    await composerForm.screenshot({
      path: path.join(artifact, `reference-draft-preview-${theme}.png`),
    });
    await page.evaluate(() => window.promptSendFixture.resumeSelection());
    await page.waitForFunction((text) => {
      const editor = document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor');
      return editor && !editor.readOnly && editor.value === text;
    }, draftWithPlugin);
    assert.deepEqual(await highlights.allTextContents(), labels);
    const draftSamples = await draftFrames.evaluate((observation) => observation.stop());
    await draftFrames.dispose();
    assert.ok(draftSamples.some(({ text, readOnly }) => readOnly && text === draftWithPlugin));
    assert.ok(
      draftSamples.every(({ text }) => !text || text === otherDraft || text === draftWithPlugin),
    );

    await input.fill('再看 @');
    await options.last().waitFor();
    assert.equal(await bareReads(), 1, 'a completed query is reused');
    await page.clock.setFixedTime(Date.now() + 60_000);
    await input.press('Escape');
    await menu.waitFor({ state: 'detached' });
    await input.fill('@');
    await options.last().waitFor();
    assert.equal(await bareReads(), 1, 'elapsed time does not invalidate the cache');
    await page.evaluate(() => window.promptSendFixture.changeReferenceCatalogue());
    await page.waitForFunction(
      () =>
        window.promptSendFixture.referenceReads.filter(
          ({ sessionId, query }) => sessionId === 'a' && query === '',
        ).length === 2,
    );
    assert.equal(await menu.getAttribute('aria-busy'), 'true');
    assert.equal(await options.count(), 0);
    await input.press('Enter');
    assert.equal(await promptText(input), '@');
    assert.equal(await options.count(), 0);
    await page.evaluate(() => window.promptSendFixture.resolveReferenceRead());
    await options.getByText('docx updated', { exact: true }).waitFor();
    assert.equal(await options.getByText('docx', { exact: true }).count(), 0);
    assert.equal(await input.evaluate((element) => document.activeElement === element), true);

    const commands = page.getByRole('listbox', { name: '快捷命令' });
    await input.fill('/');
    assert.deepEqual(await highlights.allTextContents(), []);
    await commands.getByRole('option', { name: '/new 新对话' }).waitFor();
    await input.press('Escape');
    await commands.waitFor({ state: 'detached' });
    assert.equal(await promptText(input), '/');
    for (const literal of ['/unknown', '/usr/bin', '查看 /new']) {
      await input.fill(literal);
      assert.equal(await commands.count(), 0);
      assert.deepEqual(await highlights.allTextContents(), []);
      assert.equal(await promptText(input), literal);
    }
    await input.fill('保留这段草稿\n/n');
    await commands.getByRole('option', { name: '/new 新对话', selected: true }).waitFor();
    assert.deepEqual(await highlights.allTextContents(), []);
    await input.press('Enter');
    await page.getByRole('textbox', { name: '新对话草稿' }).waitFor();
    await input.fill('/');
    const newCommand = commands.getByRole('option', { name: '/new 新对话' });
    await newCommand.waitFor();
    assert.deepEqual(await highlights.allTextContents(), []);
    await newCommand.click();
    await commands.waitFor({ state: 'detached' });
    assert.equal(await promptText(input), '');
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await page.getByRole('textbox', { name: '当前会话私有草稿' }).waitFor();
    assert.equal(await promptText(input), '保留这段草稿\n');
    await input.fill('@');
    await options.getByText('docx updated', { exact: true }).waitFor();
    assert.equal(await bareReads(), 2, 'returning to the conversation reuses its updated cache');
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    await page.getByRole('textbox', { name: '当前会话私有草稿' }).waitFor();
    await input.fill('@');
    await options.getByText('Session B README.md', { exact: true }).waitFor();
    assert.equal(await bareReads('b'), 1);
    assert.equal(await bareReads(), 2);

    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await page.waitForFunction(() => {
      const editor = document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor');
      return editor && !editor.readOnly && editor.value === '@';
    });
    await input.fill('重开后看 @docs-provider');
    await options.getByText('文档插件', { exact: true }).click();
    await input.pressSequentially('@pdf');
    await options.getByText('pdf', { exact: true }).click();
    await input.evaluate((element: HTMLTextAreaElement) => {
      const position = element.value.indexOf('@pdf');
      element.setSelectionRange(position, position);
    });
    await input.press('Backspace');
    const savedBody = '重开后看 @文档插件@pdf ';
    assert.equal(await promptText(input), savedBody);
    await page.waitForFunction((body) => {
      const saved = window.promptSendFixture.draft('a');
      return (
        saved?.startsWith(body) &&
        saved.includes('（docs-provider）') &&
        saved.includes('（office.pdf）')
      );
    }, savedBody);
    await page.reload();
    await removeFixtureControls();
    await page.waitForFunction((text) => {
      const editor = document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor');
      return editor && !editor.readOnly && editor.value === text;
    }, savedBody);
    assert.deepEqual(await highlights.allTextContents(), ['@文档插件', '@pdf']);
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);

    await input.fill('@文档插件 ');
    await input.pressSequentially('@pdf');
    await options.getByText('pdf', { exact: true }).click();
    await input.pressSequentially('@docx');
    await options.getByText('docx', { exact: true }).click();
    await page.keyboard.insertText('这是什么？');
    const submittedLabels = ['@文档插件', '@pdf', '@docx'];
    await input.evaluate((element: HTMLTextAreaElement) => {
      const position = element.value.indexOf('@docx');
      element.setSelectionRange(position, position);
    });
    await input.press('Backspace');
    const submittedBody = '@文档插件 @pdf@docx 这是什么？';
    assert.equal(await promptText(input), submittedBody);
    assert.deepEqual(await highlights.allTextContents(), submittedLabels);
    const editorStyles = await presentation(highlights);
    assert.deepEqual(
      editorStyles.map(({ startPadding, endPadding }) => [startPadding, endPadding]),
      [
        [2, 1],
        [1, 0],
        [0, 2],
      ],
    );
    assert.ok(editorStyles.every(({ boxShadow }) => boxShadow !== 'none'));
    const expectReferenceGap = async (references: Locator) => {
      const separated = await references.evaluateAll((elements) => {
        const first = Array.from(elements[0]!.getClientRects()).at(-1)!;
        const second = elements[1]!.getClientRects()[0]!;
        const firstEnd = Number.parseFloat(
          getComputedStyle(elements[0]!).getPropertyValue('--prompt-mention-padding-end'),
        );
        const secondStart = Number.parseFloat(
          getComputedStyle(elements[1]!).getPropertyValue('--prompt-mention-padding-start'),
        );
        return (
          second.top > first.top ||
          (second.top === first.top && second.left - first.right - firstEnd - secondStart >= 1)
        );
      });
      assert.ok(separated, 'the spaced references have a gap or wrap onto separate rows');
    };
    await expectReferenceGap(highlights);
    await composerForm.screenshot({
      path: path.join(artifact, `reference-before-send-${theme}.png`),
    });

    await input.press('Enter');
    const outgoing = page.locator('.message.user.sending .user-message-body');
    const pendingReferences = outgoing.locator('.prompt-inline-capability');
    await pendingReferences.last().waitFor();
    assert.deepEqual(await pendingReferences.allTextContents(), submittedLabels);
    assert.deepEqual(await presentation(pendingReferences), editorStyles);
    await expectReferenceGap(pendingReferences);
    await outgoing.screenshot({ path: path.join(artifact, `reference-sending-${theme}.png`) });
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 1);

    await page.evaluate(() => window.promptSendFixture.accept());
    await page.evaluate(() => window.promptSendFixture.save());
    const savedMessage = page.locator(
      '.message.user[data-message-id^="saved-"] .user-message-body',
    );
    const savedReferences = savedMessage.locator('.prompt-inline-capability');
    await savedReferences.last().waitFor();
    assert.deepEqual(await savedReferences.allTextContents(), submittedLabels);
    assert.deepEqual(await presentation(savedReferences), editorStyles);
    assert.equal(await savedMessage.innerText(), submittedBody);
    await expectReferenceGap(savedReferences);
    assert.equal(await page.locator('.message.user').count(), 1);
    await savedMessage.screenshot({ path: path.join(artifact, `reference-saved-${theme}.png`) });
    await page.evaluate(() => window.promptSendFixture.reply());
    await page.locator('.message.assistant').last().waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

export async function verifyCompression() {
  const page = await browser.newPage({
    viewport: { width: 800, height: 720 },
    colorScheme: 'dark',
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(new URL('?compression', server.url).href);
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    // Hovering a session deliberately replaces its spinner with the row actions.
    await page.mouse.move(0, 0);
    const input = page.locator('textarea.prompt-editor:not([readonly])');
    await input.waitFor();
    const menu = page.getByRole('listbox', { name: '快捷命令' });
    const compact = menu.getByRole('option', { name: /\/compact/ });
    const row = page.locator('.context-compacted');
    const title = row.locator('[data-slot="trace-title"]');
    const animationName = () =>
      title.evaluate((element) => getComputedStyle(element).animationName);
    const compressionIcon = (statusRow: Locator) =>
      statusRow.locator('[data-slot="trace-icon"] > svg');
    const iconAppearance = (statusRow: Locator) =>
      compressionIcon(statusRow).evaluate((icon) => {
        const { x, y, width, height } = icon.getBoundingClientRect();
        const container = icon.closest('.context-compacted')!;
        const rowBounds = container.getBoundingClientRect();
        return {
          color: getComputedStyle(icon).color,
          width,
          height,
          offsetX: x - rowBounds.x,
          offsetY: y - rowBounds.y,
          rowBorder: getComputedStyle(container).borderInlineStartWidth,
        };
      });
    const assertManualResult = async () => {
      const result = row.locator('.context-compression-result');
      await result.getByText('上下文已压缩至约 20K tokens', { exact: true }).waitFor();
      await result.getByText('压缩前约 100K', { exact: true }).waitFor();
      const fontSizes = await result.locator('span, strong').evaluateAll((parts) => {
        const title = parts[0]!.closest('[data-slot="trace-title"]')!;
        return [title, ...parts].map((part) => getComputedStyle(part).fontSize);
      });
      assert.deepEqual([...new Set(fontSizes)], ['14px']);
      assert.equal(await animationName(), 'none');
      assert.equal(await row.count(), 1);
      assert.equal(await row.evaluate((element) => element.closest('.agent-turn')), null);
    };
    const count = () => page.evaluate(() => window.promptSendFixture.posts.length);
    const elapsed = page.locator('.agent-turn-status-label').filter({ hasText: '用时' });
    await page.getByText('原始回复', { exact: true }).waitFor();
    const existingElapsed = await elapsed.count();
    await input.fill('原草稿\n/');
    assert.equal(await compact.count(), 0);
    await input.fill('/');
    await compact.waitFor();
    assert.equal(
      await compact.evaluate((element) => getComputedStyle(element).borderRadius),
      '8px',
    );
    await input.press('Escape');
    await compact.waitFor({ state: 'hidden' });
    assert.equal(await input.inputValue(), '/');
    assert.equal(await count(), 0);
    await input.fill('/co');
    await compact.waitFor();
    assert.equal(
      await input.getAttribute('aria-activedescendant'),
      await compact.getAttribute('id'),
    );
    await page.screenshot({ path: path.join(artifact, 'compression-menu.png') });
    await input.press('Enter');
    await page.waitForFunction(() => window.promptSendFixture.posts.length === 1);
    await compact.waitFor({ state: 'hidden' });
    assert.equal(await input.inputValue(), '');
    assert.equal(await input.evaluate((element) => element === document.activeElement), true);
    await row.getByText('正在压缩上下文', { exact: true }).waitFor();
    assert.equal(await animationName(), 'tw-shimmer');
    const originalIcon = await iconAppearance(row);
    const originalGlyph = await compressionIcon(row).innerHTML();
    assert.equal(originalIcon.rowBorder, '0px');
    assert.equal(await row.locator('[data-slot="trace-description"]').count(), 0);
    const activeColor = await title.evaluate((element) => getComputedStyle(element).color);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await animationName(), 'none');
    const staticStyle = await title.evaluate((element) => {
      const style = getComputedStyle(element);
      return { color: style.color, fill: style.webkitTextFillColor };
    });
    assert.notEqual(activeColor, staticStyle.color);
    assert.equal(staticStyle.fill, staticStyle.color);
    await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' });
    assert.equal(await animationName(), 'none');
    assert.notEqual(
      await title.evaluate((element) => getComputedStyle(element).webkitTextFillColor),
      'rgba(0, 0, 0, 0)',
    );
    await page.emulateMedia({ forcedColors: 'none' });
    assert.equal(await animationName(), 'tw-shimmer');
    const sessionA = page.getByRole('button', { name: 'Session A', exact: true });
    const sessionB = page.getByRole('button', { name: 'Session B', exact: true });
    const sidebarBusy = sessionA.getByLabel('会话运行中');
    await sidebarBusy.waitFor();
    assert.equal(await sessionB.getByLabel('会话运行中').count(), 0);
    const startingButton = page.getByRole('button', { name: '正在压缩上下文', exact: true });
    await startingButton.waitFor();
    assert.equal(await startingButton.getAttribute('aria-busy'), 'true');
    assert.equal(await startingButton.isEnabled(), false);
    assert.equal(await row.count(), 1);
    assert.equal(await row.locator('[data-status="running"]').count(), 0);
    const originalRow = await row.elementHandle();
    const assertSameRow = async () => {
      assert.equal(await row.count(), 1);
      assert.equal(
        await row.evaluate((element, original) => element === original, originalRow),
        true,
      );
    };
    await page.evaluate(() => window.promptSendFixture.showCompression('starting'));
    const stop = page.getByRole('button', { name: '停止任务', exact: true });
    await stop.waitFor();
    assert.equal(await stop.isEnabled(), false);
    await sidebarBusy.waitFor();
    await assertSameRow();
    assert.equal(await page.locator('.agent-turn-running').count(), 0);
    await page.evaluate(() => window.promptSendFixture.settleCompression(true));
    await page.evaluate(() => window.promptSendFixture.showCompression('preparing'));
    await stop.waitFor();
    assert.equal(await stop.isEnabled(), true);
    await assertSameRow();
    await input.fill('下一条草稿');
    for (const phase of [
      'preparing',
      'summarizing',
      'validating',
      'finishing',
      'completed',
    ] as const) {
      await page.evaluate((phase) => window.promptSendFixture.showCompression(phase), phase);
      if (phase === 'completed') {
        await assertManualResult();
        assert.deepEqual(await iconAppearance(row), originalIcon);
        assert.ok(
          (await compressionIcon(row).innerHTML()) === originalGlyph,
          'same compression glyph',
        );
        await sidebarBusy.waitFor({ state: 'hidden' });
      } else {
        if (phase === 'finishing')
          await page
            .getByRole('button', { name: '停止任务', exact: true })
            .waitFor({ state: 'hidden' });
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
        await row.getByText('正在压缩上下文', { exact: true }).waitFor();
        assert.equal(
          await page.locator('.agent-turn-status-label').filter({ hasText: '进行中' }).count(),
          0,
        );
        if (phase === 'summarizing') {
          const guide = page.getByRole('button', { name: '引导发送排队消息', exact: true });
          await guide.click();
          const deferred = page.getByRole('button', {
            name: '当前任务结束后发送排队消息',
            exact: true,
          });
          await deferred.waitFor();
          assert.equal(await deferred.isEnabled(), false);
          assert.deepEqual(
            await page.evaluate(() => window.promptSendFixture.deferredCompressionInputs),
            ['queued-compression'],
          );
        }
      }
      await assertSameRow();
      assert.equal(await elapsed.count(), existingElapsed);
      assert.equal(await input.inputValue(), '下一条草稿');
      assert.equal(await page.locator('.message.user').count(), 1);
      assert.equal(await page.getByText('原始问题', { exact: true }).count(), 1);
      assert.equal(await page.getByText('Stored compression summary').count(), 0);
    }
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')?.value ===
        '另一会话草稿',
    );
    await input.fill('/');
    await compact.click();
    await page.waitForFunction(() => window.promptSendFixture.posts.length === 2);
    await page.evaluate(() => window.promptSendFixture.settleCompression(false));
    await page.getByText('压缩结果待核对，请从「会话工具」的 Context 查询原结果。').waitFor();
    await row.getByText('上下文压缩结果待核对', { exact: true }).waitFor();
    await page.reload();
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await page.getByText('原始回复', { exact: true }).waitFor();
    await assertManualResult();
    assert.equal(await input.inputValue(), '下一条草稿');
    const requests = await page.evaluate(() => window.promptSendFixture.posts);
    assert.deepEqual(
      requests.map((request) => [request.method, 'sessionId' in request && request.sessionId]),
      [
        ['context.compressCurrent', 'a'],
        ['context.compressCurrent', 'b'],
      ],
    );
    await input.fill('/compact');
    await input.press('Escape');
    await page.getByRole('button', { name: '压缩当前会话上下文', exact: true }).click();
    await page.waitForFunction(() => window.promptSendFixture.posts.length === 3);
    const direct = await page.evaluate(() => window.promptSendFixture.posts.at(-1));
    assert.ok(direct?.method === 'context.compressCurrent' && direct.sessionId === 'a');
    await page.evaluate(() =>
      window.promptSendFixture.settleCompression({ code: 'permission_denied' }),
    );
    await page.getByText('无法手动压缩。当前身份没有在此会话中发起压缩的权限。').waitFor();
    await assertManualResult();

    await input.fill('/compact');
    await input.press('Enter');
    await page.waitForFunction(() => window.promptSendFixture.posts.length === 4);
    await page.evaluate(() =>
      window.promptSendFixture.settleCompression({ error: 'workspace_identity_unavailable' }),
    );
    await page
      .getByText('无法手动压缩。工作区路径当前不可确认，请检查工作区是否仍可访问。')
      .waitFor();
    await assertManualResult();

    await input.fill('/compact');
    await input.press('Enter');
    await page.waitForFunction(() => window.promptSendFixture.posts.length === 5);
    await page.evaluate(() => window.promptSendFixture.settleCompression(true));
    await page.getByText('正在压缩上下文', { exact: true }).waitFor();
    await input.fill('拒绝回执到达前编辑的草稿');
    await page.evaluate(() =>
      window.promptSendFixture.rejectAcceptedCompression('recovery_required'),
    );
    await page.getByText('无法手动压缩。会话有待恢复的执行记录，请先核对原任务。').waitFor();
    await page.getByText('正在压缩上下文', { exact: true }).waitFor({ state: 'detached' });
    assert.equal(await promptText(input), '拒绝回执到达前编辑的草稿');
    await assertManualResult();
    await page.waitForFunction(() => {
      const saved = JSON.parse(sessionStorage.getItem('prompt-fixture-history') ?? 'null') as {
        drafts: [string, { content: string }][];
      } | null;
      return saved?.drafts.find(([id]) => id === 'a')?.[1].content === '拒绝回执到达前编辑的草稿';
    });
    const longHistory = await page.evaluate(() => {
      const saved = JSON.parse(sessionStorage.getItem('prompt-fixture-history') ?? 'null') as {
        epoch: number;
        histories: [string, import('@kite-ai/client').Message[]][];
        runs: [string, import('@kite-ai/client').Run[]][];
      } | null;
      const history = saved?.histories.find(([id]) => id === 'a')?.[1];
      const runs = saved?.runs.find(([id]) => id === 'a')?.[1];
      const prior = runs?.find(({ id }) => id === 'compression-run');
      if (!saved || !history || !runs || !prior) throw Error('missing_cold_compression_fixture');
      const commandId = 'failed-compression-command';
      const runId = 'failed-compression-run';
      const reason = 'image_delivery_pending';
      runs.push({
        ...prior,
        id: runId,
        originCommandId: commandId,
        status: 'failed',
        isActive: false,
        createdAt: Date.now() - 121_000,
        finishedAt: Date.now() - 120_000,
        reason,
      });
      history.push({
        id: `manual-compression-${runId}`,
        sessionId: 'a',
        runId,
        seq: String(BigInt(history.at(-1)!.seq) + 1n),
        role: 'system',
        status: 'complete',
        content: 'Context compression failed.',
        originCommandId: commandId,
        compression: {
          id: `manual-compression-${runId}`,
          trigger: 'manual',
          status: 'failed',
          reason,
        },
      });
      saved.epoch++;
      sessionStorage.setItem('prompt-fixture-history', JSON.stringify(saved));

      const olderInputs = 32;
      for (const message of history)
        message.seq = String(BigInt(message.seq) + BigInt(olderInputs));
      history.unshift(
        ...Array.from({ length: olderInputs }, (_, index): import('@kite-ai/client').Message => ({
          id: `older-input-${index}`,
          sessionId: 'a',
          runId: null,
          role: 'user',
          status: 'complete',
          seq: String(index + 1),
          content: '更早的消息',
        })),
      );
      return JSON.stringify(saved);
    });
    await page.addInitScript(() => {
      const flashes: string[] = [];
      Object.defineProperty(window, 'coldCompressionFlashes', { value: flashes });
      new MutationObserver(() => {
        if (document.body?.textContent?.includes('本轮异常结束')) flashes.push('generic failure');
        const rows = [...document.querySelectorAll('.context-compacted')].filter((element) =>
          element.textContent?.includes('上下文压缩失败'),
        );
        if (rows.length > 1) flashes.push('duplicate failure');
      }).observe(document, { subtree: true, childList: true, characterData: true });
    });
    await page.reload();
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    const failure = row.filter({ hasText: '上下文压缩失败 · 会话中仍有未完成交付的图片' });
    await failure.waitFor();
    assert.equal(await row.count(), 1);
    assert.deepEqual(await iconAppearance(failure), originalIcon);
    assert.ok(
      (await compressionIcon(failure).innerHTML()) === originalGlyph,
      'same compression glyph',
    );
    assert.notEqual(
      await failure
        .locator('[data-slot="trace-title"]')
        .evaluate((element) => getComputedStyle(element).color),
      originalIcon.color,
    );
    assert.equal(await elapsed.count(), existingElapsed);
    assert.equal(await failure.evaluate((element) => element.closest('.agent-turn')), null);
    assert.equal(await promptText(input), '拒绝回执到达前编辑的草稿');
    assert.equal(await count(), 5);
    assert.deepEqual(
      await page.evaluate(
        () => (window as Window & { coldCompressionFlashes?: string[] }).coldCompressionFlashes,
      ),
      [],
    );
    const measureSpacing = async () => {
      return page.locator('.reading-column').evaluate((column) => {
        const metadata = column.querySelector('.agent-turn-final .message-meta')!;
        const compression = column.querySelector('.context-compacted')!;
        const line = compression.querySelector('.conversation-trace-line')!.getBoundingClientRect();
        const inputRow = column
          .querySelector('[data-message-id="original-input"]')!
          .closest('.conversation-entry')!;
        return {
          before: line.top - metadata.getBoundingClientRect().bottom,
          after: compression.getBoundingClientRect().bottom - line.bottom,
          measuredRows: column.hasAttribute('data-measure-rows'),
          inputRowHeight: inputRow.getBoundingClientRect().height,
        };
      });
    };
    const shortSpacing = await measureSpacing();
    await page.evaluate((history) => {
      sessionStorage.setItem('prompt-fixture-history', history);
    }, longHistory);
    await page.reload();
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await failure.waitFor();
    const longSpacing = await measureSpacing();
    await page.screenshot({ path: path.join(artifact, 'cold-compression-failure.png') });
    assert.equal(shortSpacing.measuredRows, false);
    assert.equal(longSpacing.measuredRows, true);
    assert.ok(shortSpacing.inputRowHeight > 0);
    assert.equal(shortSpacing.inputRowHeight, longSpacing.inputRowHeight);
    const layouts = [shortSpacing, longSpacing];
    assert.ok(
      layouts.every(({ before, after }) => before > 0 && Math.abs(before - after) < 0.1),
      JSON.stringify(layouts),
    );
    await page.evaluate(() => {
      const saved = JSON.parse(sessionStorage.getItem('prompt-fixture-history') ?? 'null') as {
        epoch: number;
        histories: [string, import('@kite-ai/client').Message[]][];
      };
      const history = saved.histories.find(([id]) => id === 'a')![1];
      history.push({
        id: 'after-compression-input',
        sessionId: 'a',
        runId: null,
        role: 'user',
        status: 'complete',
        seq: String(BigInt(history.at(-1)!.seq) + 1n),
        content: '压缩后的问题',
      });
      saved.epoch++;
      sessionStorage.setItem('prompt-fixture-history', JSON.stringify(saved));
    });
    await page.reload();
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await page.getByText('压缩后的问题', { exact: true }).waitFor();
    assert.equal(await row.count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
