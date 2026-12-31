import assert from 'node:assert/strict';
import path from 'node:path';
import type { Locator, Page } from 'playwright';
import {
  artifact,
  attachmentSending,
  browser,
  cases,
  server,
} from './prompt-browser-session.fixture';
import { promptText } from './prompt-editor-text.fixture';
import type {} from './prompt-send-browser.fixture';

async function waitForUserMessagePop(page: Page) {
  await page.evaluate(async () => {
    for (const animation of document.getAnimations())
      if (animation.id === 'user-message-pop') await animation.finished;
  });
}

async function captureMarkdown(locator: Locator) {
  return locator.evaluate((element) => {
    const clone = element.cloneNode(true) as Element;
    for (const caret of clone.querySelectorAll('[data-md-caret]')) caret.remove();
    for (const node of [clone, ...clone.querySelectorAll('*')])
      for (const attribute of [...node.attributes])
        if (
          attribute.name.startsWith('data-md-') ||
          [
            'id',
            'href',
            'aria-describedby',
            'aria-disabled',
            'disabled',
            'data-disabled',
            'contenteditable',
            'tabindex',
            'title',
          ].includes(attribute.name) ||
          (attribute.name === 'style' && !attribute.value)
        )
          node.removeAttribute(attribute.name);
    // Horizontal auto margins resolve against the available editor/message width.
    const properties = [
      'fontFamily',
      'fontSize',
      'fontWeight',
      'fontStyle',
      'lineHeight',
      'marginTop',
      'marginBottom',
      'padding',
      'whiteSpace',
      'letterSpacing',
      'textAlign',
    ] as const;
    return {
      html: clone.innerHTML,
      styles: [...element.querySelectorAll('*')]
        .filter((node) => !node.closest('[data-md-caret]'))
        .map((node) =>
          Object.fromEntries(properties.map((key) => [key, getComputedStyle(node)[key]])),
        ),
    };
  });
}
async function verifyDesktopFonts(page: Page) {
  const localCjkAvailable = await page.evaluate(async () => {
    const faces = await document.fonts.load('430 14px "Kite UI CJK"', '中，').catch(() => []);
    return faces.some(({ status }) => status === 'loaded');
  });
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root } = await session.send('DOM.getDocument');
    const fonts = async (selector: string) => {
      const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
      return fonts.filter(({ glyphCount }) => glyphCount > 0).map(({ familyName }) => familyName);
    };
    const paragraph = '.message.assistant .typeset-chat > p';
    const code = `${paragraph} code, .message.assistant .typeset-chat li code`;
    const proseFonts = await fonts(paragraph);
    const codeFonts = await fonts(code);
    assert.ok(
      proseFonts.some((family) => family === 'Segoe UI'),
      JSON.stringify(proseFonts),
    );
    const isChineseFont = (family: string) =>
      localCjkAvailable ? family === 'Noto Sans SC' : /YaHei|SimSun/i.test(family);
    const navigationFonts = await fonts('.primary-navigation .button');
    assert.ok(proseFonts.some(isChineseFont), JSON.stringify(proseFonts));
    assert.ok(navigationFonts.some(isChineseFont), JSON.stringify(navigationFonts));
    assert.ok(
      codeFonts.some((family) => family === 'Consolas'),
      JSON.stringify(codeFonts),
    );
    return { proseFonts, navigationFonts, codeFonts };
  } finally {
    await session.detach();
  }
}

async function verifyMarkdownEdges(theme: 'light' | 'dark', width: number) {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme: theme });
  await page.addInitScript((theme) => localStorage.setItem('kite.desktop.theme', theme), theme);
  const results = [];
  try {
    for (const source of [
      '# 你好',
      '## 你好',
      '### 你好',
      '###### 你好',
      '前文\n\n# 末尾标题',
      '> ## 引用标题',
      '- ## 列表标题',
      '# 标题\n\n后续正文',
      '## 标题\n\n后续正文',
      '正文\n\n---',
    ]) {
      await page.goto(server.url.toString());
      await page.evaluate(() => sessionStorage.clear());
      await page.reload();
      const input = page.locator('textarea.prompt-editor');
      await input.waitFor();
      await input.fill(source);
      await input.press('Enter');
      const markdown = page.locator('.message.user .typeset-chat');
      await markdown.waitFor();
      await waitForUserMessagePop(page);
      const edges = await markdown.evaluate((element) => {
        const first = element.firstElementChild!,
          last = element.lastElementChild!,
          heading = element.querySelector('h1, h2, h3, h4, h5, h6'),
          body = element.closest('.user-message-body')!;
        return {
          firstMargin: getComputedStyle(first).marginTop,
          lastMargin: getComputedStyle(last).marginBottom,
          bottomGap: body.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom,
          heading: heading && {
            size: getComputedStyle(heading).fontSize,
            line: getComputedStyle(heading).lineHeight,
            marginTop: getComputedStyle(heading).marginTop,
            marginBottom: getComputedStyle(heading).marginBottom,
            paddingBottom: getComputedStyle(heading).paddingBottom,
            borderBottom: getComputedStyle(heading).borderBottomWidth,
          },
        };
      });
      assert.equal(edges.firstMargin, '0px', source);
      assert.equal(edges.lastMargin, '0px', source);
      assert.equal(edges.bottomGap, 8, source);
      if (edges.heading) {
        const followed = source.endsWith('后续正文');
        if (source.startsWith('## ')) {
          assert.equal(edges.heading.size, '18px');
          assert.equal(edges.heading.line, '25px');
        }
        if (source.startsWith('### ')) {
          assert.equal(edges.heading.size, '16px');
          assert.equal(edges.heading.line, '25px');
        }
        assert.equal(edges.heading.marginBottom, followed ? '9px' : '0px', source);
        assert.equal(edges.heading.borderBottom, followed ? '1px' : '0px', source);
        assert.equal(Number.parseFloat(edges.heading.paddingBottom) > 0, followed, source);
        assert.equal(edges.heading.marginTop, source.startsWith('前文') ? '18px' : '0px', source);
      }
      if (source === '# 你好') {
        const sent = await captureMarkdown(markdown);
        for (const name of ['确认受理', '保存用户消息', '完成回复'])
          await page.getByRole('button', { name, exact: true }).click();
        await page.locator('.message.assistant h1').waitFor();
        assert.deepEqual(
          await captureMarkdown(page.locator('.message.assistant .typeset-chat')),
          sent,
        );
        await page.screenshot({ path: path.join(artifact, `${theme}-${width}-heading-only.png`) });
      }
      if (source === '# 标题\n\n后续正文')
        await page.screenshot({
          path: path.join(artifact, `${theme}-${width}-heading-followed.png`),
        });
      results.push({ source, ...edges });
    }
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    const compactSource = [
      '# 等待 Agent 事件',
      '核查 Agent 输出（源码：[等待循环](packages/agent/src/extensions/host.ts:1157) 与 `packages/agent/src/extensions/task/index.ts`）',
      '**默认等待时长**',
      '- 传入 `work_refs` 且未传 `wait_ms` 时，默认最多等待 30 秒。\n- 未传 `work_refs` 且未传 `wait_ms` 时，立即返回快照。\n- 显式 `wait_ms: 0` 始终返回快照。',
      '**实际阻塞上限**',
      '1. `observationEnd = now + wait_ms`\n2. `deadline = min(observationEnd, run.deadlineAt)`，取本次观察结束时间与 Run 截止时间中的较早值。',
      '**会提前返回的情况**',
      '- 邮箱里有匹配事件 → `reason: events`。\n- 目标都已进入 `succeeded/failed/cancelled/outcome_unknown` → `reason: completed`。\n- 到 `deadline` → `reason: timeout`。',
      '| 条件 | 返回原因 |\n| --- | --- |\n| 匹配事件 | `events` |\n| 到达截止时间 | `timeout` |',
      '> 引用保持常规字重。',
      '```text\nreason: events\n```',
    ].join('\n\n');
    const input = page.locator('textarea.prompt-editor');
    await input.fill(compactSource);
    await input.press('Enter');
    for (const name of ['确认受理', '保存用户消息', '完成回复'])
      await page.getByRole('button', { name, exact: true }).click();
    const reply = page.locator('.message.assistant .typeset-chat');
    await reply.getByText('会提前返回的情况', { exact: true }).waitFor();
    const fontStyles = await reply.evaluate((element) => ({
      prose: getComputedStyle(element.querySelector('p')!).fontFamily,
      heading: getComputedStyle(element.querySelector('h1')!).fontFamily,
      code: getComputedStyle(element.querySelector('code')!).fontFamily,
    }));
    // Chromium on macOS can serialize BlinkMacSystemFont as "system-ui".
    const sans = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.fontFamily =
        '"Kite UI CJK", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
      document.body.append(probe);
      const value = getComputedStyle(probe).fontFamily;
      probe.remove();
      return value;
    });
    assert.equal(fontStyles.prose, sans);
    assert.equal(fontStyles.heading, sans);
    assert.match(fontStyles.code, /^ui-monospace,.*Consolas/i);
    const surfaceFonts = await page.evaluate(() => {
      const selectors = ['body', '.kite-client', '.sidebar', 'textarea.prompt-editor'];
      return selectors.map(
        (selector) => getComputedStyle(document.querySelector(selector)!).fontFamily,
      );
    });
    assert.deepEqual(surfaceFonts, [sans, sans, sans, sans]);
    const fontGlyphs = process.platform === 'win32' ? await verifyDesktopFonts(page) : undefined;
    results.push({ fontStyles, fontGlyphs });
    await reply.screenshot({ path: path.join(artifact, `${theme}-${width}-compact-markdown.png`) });
    const spacing = await reply.evaluate((element) => {
      const list = element.querySelector('ul')!;
      const [first, second] = list.querySelectorAll('li');
      const [firstParagraph, secondParagraph] = element.querySelectorAll(':scope > p');
      const blockGap = (next: Element, previous: Element) =>
        Math.round(
          (next.getBoundingClientRect().top - previous.getBoundingClientRect().bottom) * 10,
        ) / 10;
      const typography = (selector: string) => {
        const { fontSize, fontWeight, lineHeight } = getComputedStyle(
          element.querySelector(selector)!,
        );
        return [fontSize, fontWeight, Math.round(parseFloat(lineHeight) * 100) / 100];
      };
      return {
        prose: typography('p'),
        heading: typography('h1'),
        label: typography('strong'),
        inlineCode: typography('code')[0],
        codeBlock: typography('pre'),
        quote: typography('blockquote p'),
        table: typography('td'),
        paragraphGap: blockGap(secondParagraph!, firstParagraph!),
        listGap: blockGap(list, list.previousElementSibling!),
        item: second!.getBoundingClientRect().top - first!.getBoundingClientRect().bottom,
        fits: element.scrollWidth <= element.clientWidth,
      };
    });
    assert.deepEqual(spacing, {
      prose: ['14px', '430', 23],
      heading: ['21px', '600', 28],
      label: ['14px', '600', 23],
      inlineCode: '13px',
      codeBlock: ['12px', '400', 20],
      quote: ['14px', '400', 23],
      table: ['14px', '430', 23],
      paragraphGap: 11,
      listGap: 11,
      item: 2,
      fits: true,
    });
    const table = reply.getByRole('region', { name: '表格' });
    const tableStyle = await table.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        frame: [style.borderTop, style.borderRight, style.borderBottom, style.borderLeft],
        radius: parseFloat(style.borderTopLeftRadius),
        rowHeights: [...element.querySelectorAll('tr')].map(
          (row) => row.getBoundingClientRect().height,
        ),
        column: getComputedStyle(element.querySelector('th + th')!).borderInlineStartWidth,
        headerRule: getComputedStyle(element.querySelector('thead th')!).borderBlockEnd,
        rowRule: getComputedStyle(element.querySelector('tbody tr + tr td')!).borderBlockStart,
        overflow: style.overflowX,
      };
    });
    assert.ok(tableStyle.frame.every((edge) => edge.startsWith('1px solid ')));
    assert.ok(tableStyle.radius > 0);
    assert.ok(
      tableStyle.rowHeights.length > 0 && tableStyle.rowHeights.every(Number.isInteger),
      JSON.stringify(tableStyle),
    );
    assert.equal(tableStyle.column, '0px');
    assert.ok(tableStyle.headerRule.startsWith('1px solid '));
    assert.equal(tableStyle.headerRule, tableStyle.rowRule);
    assert.equal(tableStyle.overflow, 'auto');

    const sidebarRows = page.locator('.primary-navigation .button, .space-row');
    const sidebarAlignment = await sidebarRows.evaluateAll((rows) =>
      rows.map((row) => {
        const label = row.querySelector('.nav-copy strong') ?? row.querySelector(':scope > span')!;
        const icon = row.querySelector(':scope > svg')!;
        const center = ({ top, height }: DOMRect) => top + height / 2;
        return {
          label: label.textContent,
          offset: center(label.getBoundingClientRect()) - center(icon.getBoundingClientRect()),
        };
      }),
    );
    assert.deepEqual(sidebarAlignment, [
      { label: '新对话', offset: 0 },
      { label: '资料空间', offset: 0 },
      { label: '定时任务', offset: 0 },
      { label: '插件', offset: 0 },
      { label: 'Workspace', offset: 0 },
    ]);
    const space = page.locator('.space-row');
    await space.click();
    assert.equal(await space.getAttribute('aria-expanded'), 'false');
    await space.click();
    assert.equal(await space.getAttribute('aria-expanded'), 'true');
    await page.getByRole('button', { name: '新对话', exact: true }).hover();
    await page.locator('.client-sidebar-panel').screenshot({
      path: path.join(artifact, `${theme}-${width}-sidebar-alignment.png`),
    });

    const settings = page.getByRole('button', { name: '打开设置', exact: true });
    assert.equal(await settings.evaluate((node) => getComputedStyle(node).fontFamily), sans);
    await settings.click();
    const settingsHeading = page
      .locator('.desktop-settings-dialog .native-settings-titlebar')
      .first();
    await settingsHeading.waitFor();
    assert.equal(await settingsHeading.evaluate((node) => getComputedStyle(node).fontFamily), sans);
    const settingsNavigation = page.getByRole('navigation', { name: '设置分类', exact: true });
    if (!(await settingsNavigation.isVisible()))
      await page.getByRole('button', { name: '设置', exact: true }).click();
    await settingsNavigation.waitFor();
    const alignment = await settingsNavigation.getByRole('button').evaluateAll((buttons) => {
      const center = ({ y, height }: DOMRect) => y + height / 2;
      return buttons.map((button) => ({
        label: button.textContent?.trim(),
        offset:
          center(button.querySelector(':scope > svg')!.getBoundingClientRect()) -
          center(button.querySelector(':scope > span')!.getBoundingClientRect()),
      }));
    });
    assert.ok(alignment.length > 0);
    assert.ok(
      alignment.every(({ offset }) => Math.abs(offset) <= 1),
      JSON.stringify(alignment),
    );
    results.push({ alignment });
    await page.screenshot({
      path: path.join(artifact, `${theme}-${width}-system-font-settings.png`),
    });
    await page.getByRole('button', { name: '关闭设置', exact: true }).click();
    await reply.getByText('会提前返回的情况', { exact: true }).waitFor();

    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    const headers = Array.from({ length: 12 }, (_, index) => `FIELD_${index + 1}`);
    const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
    const wideSource = [row(headers), row(headers.map(() => '---')), row(headers)].join('\n');
    await input.fill(wideSource);
    await input.press('Enter');
    for (const name of ['确认受理', '保存用户消息', '完成回复'])
      await page.getByRole('button', { name, exact: true }).click();
    await reply.getByRole('table').waitFor();
    await table.focus();
    const wideLayout = await table.evaluate((element) => ({
      client: element.clientWidth,
      scroll: element.scrollWidth,
      focused: document.activeElement === element,
      readable: [...element.querySelectorAll('th')].every((cell) => {
        const style = getComputedStyle(cell);
        return cell.getBoundingClientRect().height <= parseFloat(style.lineHeight) + 15;
      }),
    }));
    assert.ok(
      wideLayout.scroll > wideLayout.client && wideLayout.focused && wideLayout.readable,
      JSON.stringify(wideLayout),
    );
    await table.press('ArrowRight');
    await page.waitForFunction(() => {
      const table = document.querySelector('.message.assistant .markdown-table-scroll');
      return !!table && table === document.activeElement && table.scrollLeft > 0;
    });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await table.screenshot({ path: path.join(artifact, `${theme}-${width}-wide-table.png`) });
  } finally {
    await page.close();
  }
  return results;
}

// CSS can resize the bubble before the browser dispatches resize. Capture
// the first frame after the event, even if a later frame would look correct.
function observeCollapsedPrompt() {
  function measure() {
    const crop = document.querySelector('.message.user .prompt-markdown-viewport');
    const toggle = crop?.parentElement?.querySelector('.prompt-markdown-toggle');
    if (!crop || !toggle) return { missing: true };
    const cutoff = crop.getBoundingClientRect().bottom;
    const range = document.createRange();
    const lines: DOMRect[] = [];
    const walker = document.createTreeWalker(crop, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!text.textContent?.trim()) continue;
      range.selectNodeContents(text);
      lines.push(...range.getClientRects());
    }
    return {
      height: crop.closest('.user-message-body')?.getBoundingClientRect().height,
      fullLineVisible: lines.some((line) => line.bottom <= cutoff),
      partialLineVisible: lines.some((line) => line.top < cutoff && line.bottom > cutoff),
      buttonBelowProse: toggle.getBoundingClientRect().top > cutoff,
      backgroundImage: getComputedStyle(toggle.parentElement!).backgroundImage,
    };
  }
  const frame: { before: ReturnType<typeof measure>; value?: ReturnType<typeof measure> } = {
    before: measure(),
  };
  window.addEventListener(
    'resize',
    () => {
      requestAnimationFrame(() => {
        frame.value = measure();
      });
    },
    { once: true },
  );
  return frame;
}

async function verifySendFeedback(theme: 'light' | 'dark', width: number) {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme: theme });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((theme) => localStorage.setItem('kite.desktop.theme', theme), theme);
  const alert = page.locator('.native-toast-card');
  const input = page.locator('textarea.prompt-editor');
  const loading = page.locator('.composer-action[aria-busy="true"]');
  const transcriptNotices = page.locator(
    '.conversation-viewport .delivery-status, .conversation-viewport .turn-failure, .conversation-viewport .native-toast-card',
  );
  try {
    await page.goto(server.url.toString());
    await input.waitFor();
    const paragraph =
      width === 1280
        ? '需要完整保留的正文。'
        : '这里有**加粗的文字**、`行内代码`和普通正文。'.repeat(4);
    const source = `# 长消息\n\n${`${paragraph}\n\n`.repeat(25)}`;
    await input.fill(source);
    if (width === 1280) await input.press('Enter');
    else await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
    await loading.waitFor();
    await page.getByRole('button', { name: '展开用户消息', exact: true }).waitFor();
    assert.equal(await promptText(input), '', 'the visible sending message leaves an empty editor');
    assert.equal(await alert.count(), 0);
    await page.getByRole('button', { name: '结果未知', exact: true }).click();
    await alert.waitFor();
    assert.match(await alert.innerText(), /发送结果尚未确认/);
    assert.equal(await promptText(input), source);
    assert.equal(await loading.count(), 0);
    assert.equal(await transcriptNotices.count(), 0);
    const unknownToast = await alert.elementHandle();
    await page.getByRole('button', { name: '刷新核对', exact: true }).click();
    assert.equal(
      await page.evaluate(
        (node) => node === document.querySelector('.native-toast-card'),
        unknownToast,
      ),
      true,
    );
    await waitForUserMessagePop(page);
    const frame = await page.evaluateHandle(observeCollapsedPrompt);
    assert.equal(await frame.evaluate(({ before }) => before.partialLineVisible), false);
    await page.setViewportSize({ width, height: 560 });
    const sample = await page.waitForFunction((frame) => frame.value, frame);
    const collapsed = await sample.jsonValue();
    await sample.dispose();
    await frame.dispose();
    assert.deepEqual(collapsed, {
      height: 280,
      fullLineVisible: true,
      partialLineVisible: false,
      buttonBelowProse: true,
      backgroundImage: 'none',
    });
    const statusBounds = await alert.boundingBox();
    assert.ok(statusBounds && statusBounds.y >= 0 && statusBounds.y + statusBounds.height <= 560);
    await page.screenshot({ path: path.join(artifact, `${theme}-${width}-collapsed-unknown.png`) });
    const expand = page.getByRole('button', { name: '展开用户消息', exact: true });
    await expand.press('Enter');
    const collapse = page.getByRole('button', { name: '收起用户消息', exact: true });
    await collapse.waitFor();
    assert.ok((await page.locator('.message.user .user-message-body').boundingBox())!.height > 280);
    await collapse.press('Enter');
    await expand.waitFor();
    assert.equal(
      (await page.locator('.message.user .user-message-body').boundingBox())?.height,
      280,
    );
    await page.getByRole('button', { name: '确认受理', exact: true }).click();
    await alert.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: '保存用户消息', exact: true }).click();
    await page.getByRole('button', { name: '完成回复', exact: true }).click();
    await page.locator('.message.assistant').waitFor();
    assert.equal(await page.locator('.message.user').count(), 1);
    assert.equal(await transcriptNotices.count(), 0);
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 1);

    await page.setViewportSize({ width, height: 1000 });
    const failed = '已有会话发送被拒绝';
    await input.fill(failed);
    await input.press('Enter');
    await loading.waitFor();
    await page.locator('.message.user.sending').waitFor();
    assert.equal(await promptText(input), '');
    await page.evaluate(() => window.promptSendFixture.reject());
    await alert.waitFor();
    assert.equal(await promptText(input), failed);
    assert.equal(await page.locator('.message.user').count(), 1);
    assert.equal(await loading.count(), 0);

    await input.press('Enter');
    await loading.waitFor();
    await page.keyboard.insertText('等待期间输入的新草稿');
    await page.evaluate(() => window.promptSendFixture.reject());
    await alert.waitFor();
    assert.equal(await promptText(input), '等待期间输入的新草稿');
    assert.equal(await page.locator('.message.user').count(), 1);

    await page.getByRole('button', { name: '新对话', exact: true }).click();
    await page.locator('[data-model-trigger]').click();
    await page.locator('[aria-label="选择模型 model-a"]').click();
    const picker = page.locator('[aria-label="模型与思考程度"]');
    if (await picker.isVisible()) await picker.press('Escape');
    await picker.waitFor({ state: 'detached' });
    const firstDraft = '首条消息失败后保留的草稿';
    const sessionTitles = () =>
      page
        .locator('.session-row')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')).sort());
    const originalTitles = await sessionTitles();
    await input.fill(firstDraft);
    await page.locator('.composer-action:not([disabled])').waitFor();
    await input.press('Enter');
    await loading.waitFor();
    assert.equal(await alert.count(), 0);
    const pending = page.locator('.session-row[aria-current="page"]');
    await page.locator('.message.user.sending').waitFor();
    const title = Array.from(firstDraft).slice(0, 10).join('');
    assert.equal(await pending.isDisabled(), true);
    assert.equal(await pending.getAttribute('aria-label'), title);
    assert.deepEqual(await sessionTitles(), [...originalTitles, title].sort());
    await page.evaluate(() => window.promptSendFixture.publishFirstPreparation());
    assert.equal(await pending.isDisabled(), true);
    assert.equal(await page.locator('.breadcrumb strong').textContent(), title);
    assert.equal(await input.getAttribute('aria-label'), '新对话草稿');
    await page.evaluate(() => window.promptSendFixture.rejectFirst());
    await alert.waitFor();
    assert.match(await alert.innerText(), /消息未发送/);
    assert.equal(await loading.count(), 0);
    assert.equal(await input.getAttribute('aria-label'), '新对话草稿');
    assert.equal(await page.locator('.message.user').count(), 0);
    assert.equal(await transcriptNotices.count(), 0);
    assert.equal(await promptText(input), firstDraft);
    assert.deepEqual(await sessionTitles(), originalTitles);
    await page.screenshot({ path: path.join(artifact, `${theme}-${width}-first-failure.png`) });
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    await alert.waitFor({ state: 'detached' });
    assert.equal(await transcriptNotices.count(), 0);
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 4);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
  return { receiptUnconfirmed: true, existingRejection: true, firstRejectionWithoutSession: true };
}
async function verifySendingInput(
  theme: 'light' | 'dark',
  width: number,
  summaryHidden = width === 800,
) {
  const firstHeader = process.argv.includes('--first-header');
  const reconcileFirstInput = firstHeader && width === 1100;
  const reduce = width === 800 && theme === 'dark';
  const page = await browser.newPage({
    viewport: { width, height: 1000 },
    colorScheme: theme,
    reducedMotion: reduce ? 'reduce' : 'no-preference',
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(
    ({ theme, summaryHidden }) => {
      localStorage.setItem('kite.desktop.theme', theme);
      if (summaryHidden) localStorage.setItem('kite.desktop.summary-visibility', 'closed');
    },
    { theme, summaryHidden },
  );
  const observations = [];
  try {
    await page.goto(
      new URL(
        firstHeader ? '?macos' : attachmentSending ? '?attachments' : '',
        server.url,
      ).toString(),
    );
    for (const first of firstHeader ? [true] : [false, true]) {
      if (first) {
        await page.getByRole('button', { name: '新对话', exact: true }).click();
        await page.locator('[data-model-trigger]').click();
        await page.locator('[aria-label="选择模型 model-a"]').click();
        await page.locator('[aria-label="模型与思考程度"]').press('Escape');
        const picker = page.locator('[aria-label="模型与思考程度"]');
        if (await picker.isVisible()) await picker.press('Escape');
        await picker.waitFor({ state: 'detached' });
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
      }
      const input = page.locator('textarea.prompt-editor');
      const source = first ? '新会话首条消息' : '已有会话的新消息';
      const next = first ? '首条发送等待时继续输入 雪🙂' : '下一条草稿 雪🙂';
      const composerAttachment = page.locator('form .composer-attachment-name');
      if (attachmentSending)
        await composerAttachment.filter({ hasText: '原草稿附件.pdf' }).waitFor();
      await input.fill(source);
      await page.locator('.composer-action:not([disabled])').waitFor();
      await input.press('End');
      await input.evaluate(async (element) => {
        const form = element.closest('form')!;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await Promise.all(form.getAnimations().map((animation) => animation.finished));
      });
      await page.evaluate(() => {
        const original = document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')!;
        const state = { observing: true, frames: [] as unknown[] };
        Object.assign(window, { inputSendingObservation: state });
        const model = document.querySelector('[data-model-trigger]');
        const permission = document.querySelector('[data-permission-trigger]');
        const pops = new Set<Animation>();
        let firstHeader: Element | null | undefined;
        let firstRow: Element | null | undefined;
        const frame = () => {
          const input = document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')!;
          const form = input.closest('form')!,
            style = getComputedStyle(input),
            formStyle = getComputedStyle(form);
          const header = document.querySelector<HTMLElement>('.session-header');
          const title = header?.querySelector('.breadcrumb strong');
          const selected = document.querySelector('.session-row[aria-current="page"]');
          const action = form.querySelector<HTMLButtonElement>('.composer-action');
          const bubble = document.querySelector('.message.user .user-message-content');
          const bubbleStyle = bubble && getComputedStyle(bubble);
          for (const animation of document.getAnimations())
            if (animation.id === 'user-message-pop') pops.add(animation);
          firstHeader ??= title;
          firstRow ??= selected;
          const rect = (element: Element | null | undefined) => {
            const bounds = element?.getBoundingClientRect();
            return bounds && [bounds.x, bounds.y, bounds.width, bounds.height];
          };
          state.frames.push({
            popCount: pops.size,
            bubbleOpacity: bubbleStyle && Number(bubbleStyle.opacity),
            bubbleScale: bubbleStyle && new DOMMatrixReadOnly(bubbleStyle.transform).a,
            same: input === original,
            sameControls:
              model === form.querySelector('[data-model-trigger]') &&
              permission === form.querySelector('[data-permission-trigger]'),
            preparationPage: !!form.closest('.new-conversation-page'),
            firstComposer: input.getAttribute('aria-label') === '新对话草稿',
            header: !!header,
            thinkingVisible: Array.from(document.querySelectorAll('.conversation-trace-line')).some(
              (node) =>
                node.textContent?.includes('思考中') &&
                node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }),
            ),
            headerBounds: rect(header),
            titleBounds: rect(title),
            contentBounds: rect(form.closest('main')),
            browserBounds: rect(header?.querySelector('.session-tabs-toggle')),
            summaryMode: header
              ?.closest('.client-main-panel')
              ?.getAttribute('data-environment-mode'),
            panelBounds: rect(header?.closest('.client-main-panel')),
            turnRows: Array.from(
              document.querySelectorAll(
                '.message.user, .conversation-turn-notice, .agent-turn-status-label',
              ),
              (node) => ({
                label: node.textContent,
                bounds: rect(node),
                visible: node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }),
                entry: node
                  .closest('.conversation-entry')
                  ?.getAttribute('data-conversation-entry-key'),
              }),
            ),

            sameTitle: firstHeader === title && firstRow === selected,
            selectedTitle: selected?.getAttribute('aria-label'),
            pendingRow: selected?.matches(':disabled'),
            model: form.querySelector('[data-model-trigger]')?.textContent,
            permission: form.querySelector('[data-permission-trigger]')?.textContent,
            headerTitle: (title?.querySelector('.sr-only') ?? title)?.textContent,
            value: input.value,
            submittedVisible: !!document.querySelector('.message.user.sending'),
            sendBusy: action?.getAttribute('aria-busy') === 'true',
            sendDisabled: action?.disabled,
            userMessages: document.querySelectorAll('.message.user').length,
            composerAttachments: form.querySelectorAll('.composer-attachment-name').length,
            attachmentMessages: [...document.querySelectorAll('.message.user')].filter((message) =>
              message.textContent?.includes('原草稿附件.pdf'),
            ).length,
            disabled: input.disabled,
            readOnly: input.readOnly,
            focused: document.activeElement === input,
            opacity: style.opacity,
            border: formStyle.borderColor,
            shadow: formStyle.boxShadow,
            height: input.getBoundingClientRect().height,
            display: formStyle.display,
            visibility: formStyle.visibility,
          });
          if (state.observing) requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
        return new Promise((resolve) => requestAnimationFrame(resolve));
      });
      const beforePosts = await page.evaluate(() => window.promptSendFixture.posts.length);
      if (firstHeader) await page.evaluate(() => window.promptSendFixture.holdFirstDraft());
      if (firstHeader && summaryHidden) await page.locator('.composer-action').click();
      else await input.press('Enter');
      if (firstHeader) {
        await page.waitForFunction(() => window.promptSendFixture.firstDraftHeld());
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        await page.evaluate(() => window.promptSendFixture.releaseFirstDraft());
      }
      await page.locator('.composer-action[aria-busy="true"]').waitFor();
      await page.locator('.message.user.sending').waitFor();
      if (attachmentSending) {
        await page.locator('.message.user.sending').getByText('原草稿附件.pdf').waitFor();
        assert.equal(await composerAttachment.count(), 0);
      }
      assert.equal(await promptText(input), '');
      assert.equal(await input.isEnabled(), true);
      assert.equal(await input.getAttribute('readonly'), null);
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      await page.keyboard.insertText(next);
      await input.press('Enter');
      await page.evaluate(() =>
        document.querySelector<HTMLFormElement>('form.composer')!.requestSubmit(),
      );
      assert.equal(
        await page.evaluate(() => window.promptSendFixture.posts.length),
        beforePosts + 1,
      );
      assert.equal(await promptText(input), next);
      await page.screenshot({
        path: path.join(
          artifact,
          `${theme}-${width}-${first ? 'first' : 'existing'}-input-sending.png`,
        ),
      });
      if (first) {
        await page.evaluate(() => window.promptSendFixture.publishFirstPreparation());
        assert.equal(await page.locator('.composer-action').getAttribute('aria-busy'), 'true');
        await page.evaluate(() => window.promptSendFixture.publishFirstInput());
        await page.locator('.message.user.sending').waitFor({ state: 'detached' });
        assert.equal(await page.locator('.composer-action').getAttribute('aria-busy'), 'true');
        assert.equal(await page.locator('.composer-action').isDisabled(), true);
        assert.equal(await page.locator('.message.user').count(), 1);
        assert.equal(await page.evaluate(() => window.promptSendFixture.phase()), 'sending');
        assert.equal(await promptText(input), next);
        await input.press('Enter');
        assert.equal(
          await page.evaluate(() => window.promptSendFixture.posts.length),
          beforePosts + 1,
        );
      }
      await page.evaluate(() => window.promptSendFixture.accept());
      await page.locator('textarea[aria-label="当前会话私有草稿"]').waitFor();
      await page.locator('.composer-action:not([aria-busy])').waitFor();
      assert.equal(await promptText(input), next);
      if (firstHeader) {
        await page.locator('.agent-turn-status-label', { hasText: /进行中|Running/ }).waitFor();
        if (reconcileFirstInput) {
          await page.locator('.message.user[data-message-id^="saved-"]').waitFor();
          await page.evaluate(() => window.promptSendFixture.holdFirstInputForNextRead());
          await page.waitForFunction(() => window.promptSendFixture.firstInputReadWithheld());
          await page.evaluate(
            () =>
              new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          );
          await page.evaluate(() => window.promptSendFixture.releaseFirstInput());
          await page.locator('.message.user[data-message-id^="saved-"]').waitFor();
        }

        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
      }
      if (firstHeader) {
        await page.evaluate(() => window.promptSendFixture.think());
        await page.getByText('思考中', { exact: true }).first().waitFor();
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
      }
      if (!first) await page.evaluate(() => window.promptSendFixture.save());
      await page.evaluate(() => window.promptSendFixture.reply());
      await page.locator('.message.assistant').last().waitFor();
      await waitForUserMessagePop(page);
      if (attachmentSending)
        await page
          .locator('.message.user[data-message-id^="saved-"]')
          .getByText('原草稿附件.pdf')
          .waitFor();
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const frames = await page.evaluate(() => {
        const state = (
          window as unknown as {
            inputSendingObservation: {
              observing: boolean;
              frames: {
                popCount: number;
                bubbleOpacity: number | null;
                bubbleScale: number | null;
                same: boolean;
                sameControls: boolean;
                preparationPage: boolean;
                firstComposer: boolean;
                header: boolean;
                thinkingVisible: boolean;
                headerBounds?: number[];
                titleBounds?: number[];
                contentBounds?: number[];
                browserBounds?: number[];
                summaryMode?: string;
                panelBounds?: number[];
                turnRows: { label: string; bounds: number[]; visible: boolean; entry?: string }[];

                sameTitle: boolean;
                pendingRow?: boolean;
                selectedTitle?: string;
                headerTitle?: string;
                model?: string;
                permission?: string;
                sendDisabled: boolean;
                value: string;
                submittedVisible: boolean;
                sendBusy: boolean;
                userMessages: number;
                composerAttachments: number;
                attachmentMessages: number;
                disabled: boolean;
                readOnly: boolean;
                focused: boolean;
                opacity: string;
                border: string;
                shadow: string;
                height: number;
                display: string;
                visibility: string;
              }[];
            };
          }
        ).inputSendingObservation;
        state.observing = false;
        return state.frames;
      });
      await Bun.write(
        path.join(artifact, `${theme}-${width}-${first ? 'first' : 'existing'}-input-frames.json`),
        JSON.stringify(frames, null, 2),
      );
      assert.ok(frames.length > 1);
      const bubbles = frames.filter((frame) => frame.bubbleScale !== null);
      assert.equal(frames.at(-1)!.popCount, reduce ? 0 : 1);
      assert.equal(bubbles.at(-1)!.bubbleScale, 1);
      assert.equal(bubbles.at(-1)!.bubbleOpacity, 1);
      if (reduce) {
        assert.ok(bubbles.every((frame) => frame.bubbleScale === 1 && frame.bubbleOpacity === 1));
      } else {
        assert.ok(
          bubbles.some(
            ({ bubbleScale, bubbleOpacity }) =>
              bubbleScale !== null &&
              bubbleScale < 1 &&
              bubbleOpacity !== null &&
              bubbleOpacity > 0 &&
              bubbleOpacity < 1,
          ),
          'the sending bubble scales and fades in',
        );
      }
      if (firstHeader) {
        const headerFrames = frames.filter((frame) => frame.header);
        const headerBounds = headerFrames[0]?.headerBounds;
        assert.ok(headerBounds);
        for (const frame of headerFrames) {
          assert.deepEqual(
            frame.headerBounds,
            headerBounds,
            'titlebar bounds persist through handoff',
          );
          assert.equal(frame.headerBounds?.[2], frame.panelBounds?.[2]);
          assert.deepEqual(
            frame.titleBounds?.slice(0, 2),
            headerFrames[0]!.titleBounds?.slice(0, 2),
          );
        }
        assert.ok(
          frames.every((frame) => frame.contentBounds?.[1] === headerBounds[1]! + headerBounds[3]!),
          'the hidden titlebar reserves the same height before and during first send',
        );
        const firstReply = frames.findIndex((frame) => frame.turnRows.some((row) => row.visible));
        assert.ok(firstReply >= 0);
        const firstRows = frames[firstReply]!.turnRows.filter((row) => row.visible);
        assert.equal(firstRows.length, 2);
        assert.ok(
          frames.some((frame) => frame.thinkingVisible),
          'a thinking row is painted before the reply',
        );
        for (const frame of frames.slice(firstReply)) {
          const rows = frame.turnRows.filter((row) => row.visible);
          assert.equal(
            rows.length,
            2,
            'one first input precedes one status throughout the handoff',
          );
          assert.ok(rows[0]!.label.startsWith(source));
          assert.equal(rows[0]!.entry, firstRows[0]!.entry);
          assert.equal(rows[1]!.entry, firstRows[1]!.entry);
          assert.deepEqual(rows[0]!.bounds.slice(0, 2), firstRows[0]!.bounds.slice(0, 2));
          assert.deepEqual(rows[1]!.bounds.slice(0, 2), firstRows[1]!.bounds.slice(0, 2));
        }
        const ready = headerFrames.filter((frame) => !frame.preparationPage);
        assert.ok(ready.length > 0);
        for (const frame of ready) {
          assert.equal(
            frame.summaryMode,
            summaryHidden ? 'closed' : width === 1600 ? 'docked' : 'overlay',
          );
          assert.ok(frame.browserBounds);
          assert.deepEqual(frame.browserBounds, ready[0]!.browserBounds);
        }
      }
      if (first && !reconcileFirstInput) {
        const observed = frames.findIndex(
          (frame) => frame.preparationPage && frame.userMessages === 1 && !frame.submittedVisible,
        );
        assert.ok(observed >= 0);
        assert.ok(frames.slice(observed).every((frame) => frame.userMessages === 1));
      }
      assert.deepEqual(
        [...new Set(frames.map((frame) => frame.preparationPage))],
        first ? [true, false] : [false],
      );
      for (const frame of frames) {
        assert.equal(frame.header, !frame.preparationPage || !!frame.selectedTitle);
        if (first && frame.preparationPage && frame.selectedTitle)
          assert.equal(frame.headerTitle, frame.selectedTitle);
      }
      if (first) {
        assert.equal(frames[0]!.header, false);
        const sent = frames.findIndex((frame) => frame.userMessages === 1);
        assert.ok(sent > 0);
        assert.equal(frames[sent]!.pendingRow, true);
        assert.equal(frames[sent]!.selectedTitle, source);
        assert.ok(
          frames
            .slice(0, sent)
            .every((frame) => !frame.header && !frame.selectedTitle && frame.value === source),
        );
        for (const frame of frames.slice(sent)) {
          assert.ok(frame.header && frame.selectedTitle && frame.sameTitle);
          assert.equal(frame.headerTitle, frame.selectedTitle);
          if (frame.firstComposer) assert.ok(frame.sendBusy && frame.sendDisabled);
          assert.ok(frame.sameControls);
          assert.ok(frame.model && frame.model !== '选择模型');
          assert.ok(frame.permission && frame.permission !== '审核方式');
        }
        assert.equal(frames.at(-1)!.pendingRow, false);
        const ready = frames.findIndex((frame, index) => index >= sent && !frame.sendBusy);
        assert.ok(ready > sent && frames.slice(ready).every((frame) => !frame.sendBusy));
      }
      const firstVisibleFrame = frames.find((frame) => frame.submittedVisible);
      assert.equal(
        firstVisibleFrame?.value,
        '',
        'the first visible sending frame clears the draft',
      );
      if (attachmentSending) {
        assert.ok(frames.some((frame) => frame.composerAttachments === 1));
        assert.ok(frames.some((frame) => frame.submittedVisible && frame.attachmentMessages === 1));
        for (const frame of frames)
          assert.equal(
            frame.composerAttachments + frame.attachmentMessages,
            1,
            'the attachment is visible only once through dispatch and saved history',
          );
      }
      assert.ok(
        frames.every(
          (frame) =>
            frame.same &&
            !frame.disabled &&
            frame.opacity === '1' &&
            frame.display === 'flex' &&
            frame.visibility === 'visible',
        ),
        'sending preserves the native control and its appearance',
      );
      assert.ok(
        frames.every((frame) => frame.focused),
        'sending from the focused editor retains focus through acknowledgement and history',
      );
      assert.equal(new Set(frames.map((frame) => frame.border)).size, 1, 'no focus-border flash');
      assert.ok(
        frames.every((frame) => frame.shadow === 'none'),
        'no composer shadow or focus ring',
      );
      await page.screenshot({
        path: path.join(
          artifact,
          `${theme}-${width}-${first ? 'first' : 'existing'}-input-accepted.png`,
        ),
      });
      if (firstHeader) {
        assert.deepEqual(errors, []);
        return [{ first, frames }];
      }
      await page.locator('.composer-action:not([disabled])').waitFor();
      await input.press('Enter');
      await page.locator('.composer-action[aria-busy="true"]').waitFor();
      assert.equal(await input.isEnabled(), true);
      assert.equal(await input.getAttribute('readonly'), null);
      assert.equal(
        await page.evaluate(() => window.promptSendFixture.posts.length),
        beforePosts + 2,
      );
      assert.equal(
        await page.evaluate(() => {
          const sent = window.promptSendFixture.posts.at(-1);
          return sent && 'intent' in sent && 'content' in sent.intent
            ? sent.intent.content
            : undefined;
        }),
        next,
      );
      // Saved history can arrive before the submission promise resolves.
      await page.evaluate(() => window.promptSendFixture.save());
      await page.locator('.message.user[data-message-id^="saved-"]').nth(1).waitFor();
      await page.locator('.composer-action:not([aria-busy])').waitFor();
      assert.equal(await page.evaluate(() => window.promptSendFixture.phase()), 'sending');
      assert.equal(await promptText(input), '');
      await page.evaluate(() => window.promptSendFixture.accept());
      await page.waitForFunction(
        () => document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')?.value === '',
      );
      await page.evaluate(() => window.promptSendFixture.reply());
      await page.locator('.composer-action:not([aria-busy])').waitFor();
      assert.equal(
        await page.evaluate(() => window.promptSendFixture.posts.length),
        beforePosts + 2,
      );
      observations.push({ first, frames });
    }
    await page.reload();
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await page.locator('.message.user[data-message-id^="saved-"]').nth(1).waitFor();
    assert.equal(await page.locator('.message.user').count(), 2);
    assert.equal(
      await page.evaluate(() => document.getAnimations().some((a) => a.id === 'user-message-pop')),
      false,
      'reopening saved messages skips the send animation',
    );
    const restored = page.locator('textarea.prompt-editor:not([readonly])');
    await restored.waitFor();
    assert.equal(await promptText(restored), '');
    if (attachmentSending) {
      assert.equal(await page.locator('form .composer-attachment-name').count(), 0);
      assert.equal(await page.locator('.message.user').getByText('原草稿附件.pdf').count(), 1);
    }
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 4);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
  return observations;
}
export async function verifyPlanShortcut(first: boolean) {
  const width = first ? 480 : 1280;
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: first ? 'light' : 'dark',
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const input = page.locator('textarea.prompt-editor');
  const closePlan = page.getByRole('button', { name: '关闭计划模式', exact: true });
  const send = page.locator('.composer-action');
  const posts = () => page.evaluate(() => window.promptSendFixture.posts);
  const arm = async () => {
    await input.fill('/plan');
    await page.getByRole('option', { name: /\/plan/ }).waitFor();
    await input.press('Enter');
    await closePlan.waitFor();
    assert.equal(await promptText(input), '');
    assert.ok(await input.evaluate((node) => document.activeElement === node));
  };
  try {
    await page.goto(new URL('?attachments&plan', server.url).toString());
    if (first) await page.getByRole('button', { name: '新对话', exact: true }).click();
    const attachment = page.locator('.composer .composer-attachment-name', {
      hasText: '原草稿附件.pdf',
    });
    await attachment.waitFor();
    const permission = await page.locator('[data-permission-trigger]').getAttribute('aria-label');
    await input.fill('/plan');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'n', selectionStart: 1, selectionEnd: 1 });
    await input.press('Enter');
    assert.equal(await closePlan.count(), 0, 'IME confirmation does not arm or send');
    assert.equal((await posts()).length, 0);
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await arm();
    assert.equal((await posts()).length, 0, 'a bare command with an attachment never submits');
    assert.equal(await attachment.count(), 1);
    assert.equal(
      await page.locator('[data-permission-trigger]').getAttribute('aria-label'),
      permission,
    );
    const chip = page.locator('.composer-plan');
    assert.ok(await chip.evaluate((node) => node.getBoundingClientRect().right <= innerWidth));
    const background = (target: Locator) =>
      target.evaluate(async (node) => {
        await new Promise(requestAnimationFrame);
        await Promise.all(node.getAnimations().map((animation) => animation.finished));
        return getComputedStyle(node).backgroundColor;
      });
    const closeOpacity = () => closePlan.evaluate((node) => getComputedStyle(node).opacity);
    await input.hover();
    assert.equal(await closeOpacity(), '0');
    const bounds = await chip.boundingBox();
    await chip.locator(':scope > svg').click();
    assert.equal(await closeOpacity(), '1');
    assert.deepEqual(await chip.boundingBox(), bounds);
    assert.ok(await closePlan.isVisible());
    await chip.getByText('计划', { exact: true }).click();
    assert.ok(await closePlan.isVisible());
    const hoverColor = await background(chip);
    assert.notEqual(hoverColor, 'rgba(0, 0, 0, 0)');
    await closePlan.hover();
    assert.equal(await closeOpacity(), '1');
    assert.equal(await background(chip), hoverColor);
    assert.equal(await background(closePlan), 'rgba(0, 0, 0, 0)');
    await page.locator('.composer').screenshot({ path: path.join(artifact, `plan-${width}.png`) });

    await input.hover();
    assert.equal(await closeOpacity(), '0');
    if (first) {
      await input.press('Tab');
      await closePlan.focus();
      assert.equal(await closeOpacity(), '1');
      await closePlan.press('Space');
      await closePlan.waitFor({ state: 'detached' });
      assert.ok(await input.evaluate((node) => document.activeElement === node));
      await input.fill('/plan 首条计划任务');
      await input.press('Enter');
      assert.equal(await promptText(input), '首条计划任务');
      await closePlan.waitFor();
      assert.equal((await posts()).length, 0, 'a missing model gates sending, not local planning');
      await page.locator('[data-model-trigger]').click();
      await page.locator('[aria-label="选择模型 model-a"]').click();
      const picker = page.locator('[aria-label="模型与思考程度"]');
      await picker.press('Escape');
      if (await picker.isVisible()) await picker.press('Escape');
      await picker.waitFor({ state: 'detached' });
      await input.fill('/plan 首条计划任务');
      await send.click();
    } else {
      await page.getByRole('button', { name: 'Session B', exact: true }).click();
      await page.locator('textarea.prompt-editor:not([readonly])').waitFor();
      assert.equal(await closePlan.count(), 0);
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
      await closePlan.waitFor();
      await input.fill('保留草稿');
      await chip.hover();
      await closePlan.click();
      await closePlan.waitFor({ state: 'detached' });
      assert.equal(await promptText(input), '保留草稿');
      assert.equal(await attachment.count(), 1);
      assert.ok(await input.evaluate((node) => document.activeElement === node));
      await input.fill('/plan 核对现有会话');
      await input.press('Enter');
    }

    const task = first ? '首条计划任务' : '核对现有会话';
    const sending = page.locator('.message.user.sending').getByText(task, { exact: true });
    await sending.waitFor();
    const sent = await posts();
    assert.equal(sent.length, 1);
    const original = sent[0]!;
    assert.equal(original.method, first ? 'conversation.send' : 'submit');
    assert.ok(original.method === 'submit' || original.method === 'conversation.send');
    assert.equal(original.intent.kind, 'run.start');
    assert.deepEqual(original.intent.extensionInputs, [
      { extensionId: 'builtin.planning', definitionVersion: '1', input: { mode: 'plan' } },
    ]);
    assert.equal(original.intent.content, task);
    assert.equal(await promptText(input), '');
    await closePlan.waitFor();
    await page.locator('.conversation-footer').screenshot({
      path: path.join(artifact, `plan-${width}-sending.png`),
    });
    const nextDraft = '回执到达前的下一条草稿';
    if (first) {
      await input.fill(nextDraft);
    } else {
      await page.evaluate(() => window.promptSendFixture.unknown());
      await page
        .locator('.native-toast-card')
        .getByText(/发送结果尚未确认/)
        .waitFor();
      assert.equal(await promptText(input), task);
      await closePlan.waitFor();
      await input.press('Enter');
      assert.equal((await posts()).length, 1, 'unknown delivery never sends a second command');
      await closePlan.press('Space');
      await arm();
      await input.fill(nextDraft);
    }
    await page.evaluate(() => window.promptSendFixture.accept());
    await page.evaluate(() => window.promptSendFixture.save());
    await page.locator('.message.user:not(.sending)').getByText(task, { exact: true }).waitFor();
    assert.equal(await page.locator('.message.user').getByText(task, { exact: true }).count(), 1);
    assert.equal(await promptText(input), nextDraft);
    await closePlan.waitFor();
    if (first) {
      await page.getByRole('textbox', { name: '当前会话私有草稿' }).waitFor();
      assert.equal(await promptText(input), nextDraft);
      assert.equal(
        await closePlan.count(),
        1,
        'the preparation marker follows the created session',
      );
    } else {
      await page.waitForFunction(
        (draft) => window.promptSendFixture.draft('a') === draft,
        nextDraft,
      );
      await page.reload();
      await input.waitFor();
      await closePlan.waitFor();
      assert.equal(await promptText(input), nextDraft);
    }
    assert.equal((await posts()).length, 1);
    if (!first) {
      await input.fill('等上一轮结束后核对');
      await input.press('Enter');
      await page.waitForFunction(() => window.promptSendFixture.posts.length === 2);
      const queued = (await posts())[1]!;
      assert.equal(queued.method, 'submit');
      assert.equal(queued.intent.kind, 'input.follow_up');
      assert.equal(queued.intent.afterRunId, 'prompt-run-1');
      assert.equal(queued.intent.contextSelectionId, 'plan-context-a');
      assert.deepEqual(queued.intent.extensionInputs, original.intent.extensionInputs);
      await page.evaluate(() => window.promptSendFixture.reject());
      const toast = page.locator('.native-toast-card');
      await toast.getByText(/发送失败/).waitFor();
      assert.equal(await promptText(input), '等上一轮结束后核对');
      await closePlan.waitFor();
      await chip.hover();
      await closePlan.click();
      const literal = '/planner 与正文中的 /plan';
      await input.fill(literal);
      await input.press('Enter');
      await page.waitForFunction(() => window.promptSendFixture.posts.length === 3);
      const ordinary = (await posts())[2]!;
      assert.equal(ordinary.method, 'submit');
      assert.equal(ordinary.intent.kind, 'input.follow_up');
      assert.equal(ordinary.intent.content, literal);
      assert.deepEqual(ordinary.intent.extensionInputs, [
        { extensionId: 'builtin.planning', definitionVersion: '1', input: { mode: 'revision' } },
      ]);
      await page.evaluate(() => window.promptSendFixture.accept());
      await closePlan.waitFor({ state: 'detached' });
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

export async function verifyPromptScenarios() {
  if (process.argv.includes('--first-header')) {
    await verifySendingInput('dark', 1600);
    await verifySendingInput('dark', 1100);
    await verifySendingInput('light', 1600, true);
    console.log(JSON.stringify({ firstHeaderCases: 3, artifact }));
    return;
  }
  for (const theme of ['light', 'dark'] as const)
    for (const width of [1280, 800]) {
      if (process.argv.includes('--feedback-only')) {
        cases.push({ theme, width, ...(await verifySendFeedback(theme, width)) });
        continue;
      }
      if (attachmentSending) {
        cases.push({ theme, width, inputSending: await verifySendingInput(theme, width) });
        continue;
      }
      if (process.argv.includes('--sending-only')) {
        const inputSending = await verifySendingInput(theme, width);
        const sendFeedback = await verifySendFeedback(theme, width);
        cases.push({ theme, width, inputSending, sendFeedback });
        continue;
      }
      const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme: theme });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.addInitScript((theme) => {
        localStorage.setItem('kite.desktop.theme', theme);
        const observation = {
          frames: [] as { width: number; height: number; top: number; image: boolean }[],
          start: performance.now(),
        };
        Object.assign(window, { coldPromptObservation: observation });
        const frame = () => {
          const body = document.querySelector('.message.user .prompt-markdown'),
            bounds = body?.getBoundingClientRect();
          if (bounds)
            observation.frames.push({
              width: bounds.width,
              height: bounds.height,
              top: bounds.top,
              image: !!body?.querySelector('.markdown-diagram img'),
            });
          if (performance.now() - observation.start < 5000) requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }, theme);
      await page.goto(server.url.toString());
      const input = page.locator('textarea.prompt-editor');
      await input.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const original = await page.evaluate(() => window.promptSendFixture.sample);
      assert.equal(await promptText(input), original);
      assert.equal(await input.locator('h1, table, img, pre').count(), 0);
      assert.equal(await page.locator('.milkdown, .ProseMirror, [contenteditable]').count(), 0);
      // The shared native control must retire another Session's undo, even for equal text.
      await page.getByRole('button', { name: 'Session B', exact: true }).click();
      await input.fill('相同草稿');
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
      await input.fill('之前的私有草稿');
      await input.press('ControlOrMeta+a');
      await page.keyboard.insertText('相同草稿');
      await page.getByRole('button', { name: 'Session B', exact: true }).click();
      await page.waitForFunction(() => {
        const input = document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor');
        return input?.value === '相同草稿' && !input.readOnly;
      });
      await input.press('ControlOrMeta+z');
      assert.equal(await promptText(input), '相同草稿');
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
      await input.fill(original);
      await input.press('ControlOrMeta+a');
      await page.keyboard.insertText('临时替换样本');
      await input.press('ControlOrMeta+z');
      assert.equal(await promptText(input), original);
      await input.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y');
      assert.equal(await promptText(input), '临时替换样本');
      const edited = original.replace('| 12 |', '| 36 |');
      await input.fill(edited);
      await input.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
      await input.press('Shift+Enter');
      assert.equal(await promptText(input), `${edited}\n`);
      const ime = await page.context().newCDPSession(page);
      await ime.send('Input.imeSetComposition', { text: 'ni', selectionStart: 0, selectionEnd: 2 });
      assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
      await page.screenshot({ path: path.join(artifact, `${theme}-${width}-composing.png`) });
      await ime.send('Input.imeSetComposition', { text: '你', selectionStart: 1, selectionEnd: 1 });
      await ime.send('Input.insertText', { text: '你好' });
      const composed = await promptText(input);
      assert.equal(composed, `${edited}\n你好`);
      await ime.send('Input.imeSetComposition', {
        text: '取消',
        selectionStart: 0,
        selectionEnd: 2,
      });
      await ime.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
      assert.equal(await promptText(input), composed);
      await ime.detach();
      const source = await promptText(input);
      assert.equal(await input.locator('table, h1').count(), 0, 'draft remains plain text');

      const label = `${theme}-${width}`;
      await page.screenshot({ path: path.join(artifact, `${label}-draft.png`) });
      await page.evaluate(() => {
        const state = {
          observing: true,
          frames: [] as { width: number; height: number; image: boolean }[],
        };
        Object.assign(window, { promptInitialCapture: state });
        const frame = () => {
          const body = document.querySelector('.message.user .prompt-markdown');
          if (body) {
            // Check layout dimensions independently of the sending bubble's visual scale.
            const style = getComputedStyle(body);
            state.frames.push({
              width: Number.parseFloat(style.width),
              height: Number.parseFloat(style.height),
              image: !!body.querySelector('.markdown-diagram img'),
            });
          }
          if (state.observing) requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      if (width === 1280) await input.press('Enter');
      else await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
      await page.locator('.message.user .prompt-markdown h1').waitFor();
      await page.screenshot({ path: path.join(artifact, `${label}-initial-render.png`) });
      await page.locator('.message.user .markdown-diagram img').waitFor();
      await waitForUserMessagePop(page);
      const initial = await page.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const state = (
          window as unknown as {
            promptInitialCapture: {
              observing: boolean;
              frames: { width: number; height: number; image: boolean }[];
            };
          }
        ).promptInitialCapture;
        state.observing = false;
        return state.frames;
      });
      assert.ok(initial.length > 0);
      assert.equal(
        new Set(initial.map((frame) => `${frame.width},${frame.height}`)).size,
        1,
        'first message render and graph preparation retain dimensions',
      );
      assert.equal(
        await page.evaluate(() => {
          const last = window.promptSendFixture.posts.at(-1);
          return last?.method === 'submit' ? last.intent.content : undefined;
        }),
        source.trimEnd(),
      );
      const userBody = page.locator('.message.user .user-message-body');
      assert.equal((await userBody.boundingBox())?.height, 360);
      const expand = page.getByRole('button', { name: '展开用户消息', exact: true });
      await expand.waitFor();
      assert.equal(await expand.getAttribute('aria-expanded'), 'false');
      const collapsed = await expand.evaluate((button) => {
        const controls = button.parentElement!;
        const viewport = controls.previousElementSibling!;
        const style = getComputedStyle(controls);
        return {
          backgroundImage: style.backgroundImage,
          boxShadow: style.boxShadow,
          buttonBelowProse:
            button.getBoundingClientRect().top > viewport.getBoundingClientRect().bottom,
        };
      });
      assert.deepEqual(collapsed, {
        backgroundImage: 'none',
        boxShadow: 'none',
        buttonBelowProse: true,
      });
      await page.screenshot({ path: path.join(artifact, `${label}-collapsed.png`) });
      await expand.click();
      assert.ok((await userBody.boundingBox())!.height > 360);
      await page.screenshot({ path: path.join(artifact, `${label}-expanded.png`) });
      await page.evaluate(() => {
        const body = document.querySelector('.message.user .prompt-markdown')!;
        const article = body.closest('.message.user')!;
        const frames: unknown[] = [];
        const mutation = { count: 0 };
        const observer = new MutationObserver((records) => {
          mutation.count += records.length;
        });
        observer.observe(body, { childList: true, subtree: true, characterData: true });
        const state = { observing: true, body, article, frames, mutation, observer };
        Object.assign(window, { promptCapture: state });
        const frame = () => {
          if (!state.observing) return;
          const current = document.querySelector('.message.user .prompt-markdown');
          const bounds = current?.getBoundingClientRect();
          frames.push({
            height: bounds?.height,
            width: bounds?.width,
            left: bounds?.left,
            sameBody: current === body,
            sameArticle: current?.closest('.message.user') === article,
            count: document.querySelectorAll('.message.user').length,
            opacity: getComputedStyle(article).opacity,
            text: current?.textContent,
          });
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      const sent = await captureMarkdown(page.locator('.message.user .typeset-chat'));
      assert.equal(await page.locator('.message.user td').nth(1).innerText(), '36');
      await page.screenshot({ path: path.join(artifact, `${label}-sending.png`) });
      await page.evaluate(() => window.promptSendFixture.accept());
      await page.waitForFunction(
        () => document.querySelector('.message.user')?.classList.contains('sending') === false,
      );
      await page.screenshot({ path: path.join(artifact, `${label}-accepted.png`) });
      await page.evaluate(() => window.promptSendFixture.save());
      await page.locator('[data-message-id^="saved-"]').waitFor();
      await page.screenshot({ path: path.join(artifact, `${label}-saved.png`) });
      await page.evaluate(() => window.promptSendFixture.refresh());
      await page.evaluate(() => window.promptSendFixture.reply());
      await page.locator('.message.assistant table').waitFor();
      await page.locator('.message.assistant .markdown-diagram img').waitFor();
      assert.deepEqual(
        await captureMarkdown(page.locator('.message.assistant .typeset-chat')),
        sent,
        'Agent replies use the same grammar and typography',
      );
      assert.equal(
        await page
          .getByText('无法确认此会话首次运行的模型协议，暂时无法发送。', { exact: true })
          .count(),
        0,
      );
      const capture = await page.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const state = (
          window as unknown as {
            promptCapture: {
              observing: boolean;
              observer: MutationObserver;
              frames: {
                height: number;
                width: number;
                left: number;
                sameBody: boolean;
                sameArticle: boolean;
                count: number;
                opacity: string;
                text: string;
              }[];
              mutation: { count: number };
            };
          }
        ).promptCapture;
        state.observing = false;
        state.observer.disconnect();
        return { frames: state.frames, mutations: state.mutation.count };
      });
      assert.ok(capture.frames.length > 3);
      assert.ok(
        capture.frames.every(
          (frame) =>
            frame.sameBody && frame.sameArticle && frame.count === 1 && frame.opacity === '1',
        ),
      );
      assert.equal(
        new Set(capture.frames.map((frame) => `${frame.height},${frame.width},${frame.left}`)).size,
        1,
        'no reflow while the receipt and saved history take over',
      );
      assert.equal(new Set(capture.frames.map((frame) => frame.text)).size, 1);
      assert.equal(capture.mutations, 0);
      await page.getByRole('button', { name: 'Session B', exact: true }).click();
      await page.locator('textarea.prompt-editor:not([readonly])').waitFor();
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
      await page.locator('[data-message-id^="saved-"] .prompt-markdown').waitFor();
      assert.equal(
        await page.locator('.message.user .prompt-markdown').getAttribute('data-expanded'),
        'true',
      );
      assert.equal(
        (await captureMarkdown(page.locator('.message.user .typeset-chat'))).html,
        sent.html,
      );
      assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 1);
      await page.screenshot({ path: path.join(artifact, `${label}-returned.png`) });
      await page.reload();
      await page.locator('.message.user .markdown-diagram img').waitFor();
      await page.locator('.message.assistant .markdown-diagram img').waitFor();
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const cold = await page.evaluate(
        () =>
          (
            window as unknown as {
              coldPromptObservation: {
                frames: { width: number; height: number; top: number; image: boolean }[];
              };
            }
          ).coldPromptObservation.frames,
      );
      assert.ok(cold.length > 1);
      assert.equal(
        new Set(cold.map((frame) => `${frame.width},${frame.height},${frame.top}`)).size,
        1,
        'cold source-to-image rendering preserves body dimensions and reading position',
      );
      assert.equal(await page.locator('.message.user').count(), 1);
      assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 1);
      assert.equal(await promptText(page.locator('.prompt-editor')), '');
      assert.equal(
        await page
          .getByRole('button', { name: '展开用户消息', exact: true })
          .getAttribute('aria-expanded'),
        'false',
      );
      assert.equal(
        (await page.locator('.message.user .user-message-body').boundingBox())?.height,
        360,
      );
      assert.equal(
        (await captureMarkdown(page.locator('.message.user .typeset-chat'))).html,
        sent.html,
      );
      await page.screenshot({ path: path.join(artifact, `${label}-reopened.png`) });
      await page.getByRole('button', { name: '展开用户消息', exact: true }).press('Enter');
      await page.getByRole('button', { name: '收起用户消息', exact: true }).click();
      assert.equal(
        (await page.locator('.message.user .user-message-body').boundingBox())?.height,
        360,
      );
      assert.equal(
        await page
          .getByRole('button', { name: '展开用户消息', exact: true })
          .evaluate((element) => element === document.activeElement),
        true,
      );
      await page.locator('.message.user .file-link').focus();
      await page.waitForFunction(
        () =>
          document
            .querySelector('.message.user .prompt-markdown')
            ?.getAttribute('data-expanded') === 'true',
      );
      const focused = await page.locator('.message.user .file-link').boundingBox();
      assert.ok(focused!.y >= 0 && focused!.y + focused!.height <= 1000);
      assert.deepEqual(errors, []);
      await page.close();
      const edges = await verifyMarkdownEdges(theme, width);
      const inputSending = await verifySendingInput(theme, width);
      const sendFeedback = await verifySendFeedback(theme, width);
      cases.push({ theme, width, initial, capture, cold, edges, inputSending, sendFeedback });
    }
  await Bun.write(
    path.join(artifact, 'report.json'),
    JSON.stringify({ browser: browser.version(), cases }, null, 2),
  );
  console.log(JSON.stringify({ passed: cases.length, artifact }));
}
