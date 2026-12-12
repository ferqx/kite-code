import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { chromium, type Locator, type Page } from 'playwright';
import { build } from 'vite';
import {
  countHistoryRenders,
  verifyHistoryIsolation,
  verifyReplyMetadata,
} from './history-isolation-browser.fixture';
import { promptText } from './prompt-editor-text.fixture';
import type {} from './prompt-send-browser.fixture';

const directory = import.meta.dir;
const historyIsolation = process.argv.includes('--history-isolation');
const attachmentSending = process.argv.includes('--attachment-sending-only');
const cache = path.resolve(directory, '../../../.cache');
mkdirSync(cache, { recursive: true });
const artifact = mkdtempSync(path.join(cache, 'prompt-send-browser-'));
const existing = process.argv
  .find((value) => value.startsWith('--built='))
  ?.slice('--built='.length);
const output = existing ? path.resolve(existing) : path.join(artifact, 'dist');
if (!existing)
  await build({
    root: path.dirname(directory),
    configFile: false,
    envFile: false,
    plugins: [...(historyIsolation ? [countHistoryRenders()] : []), react(), tailwindcss()],
    base: './',
    logLevel: 'error',
    define: { __KITE_DESKTOP_TEST_DIAGNOSTICS__: 'false', 'process.env.NODE_ENV': '"production"' },
    build: {
      outDir: output,
      emptyOutDir: false,
      lib: {
        entry: path.join(directory, 'prompt-send-browser.fixture.tsx'),
        formats: ['es'],
        fileName: 'fixture',
        cssFileName: 'fixture',
      },
      target: 'esnext',
    },
  });
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname === '/favicon.ico') return new Response(null, { status: 204 });
    if (pathname === '/')
      return new Response(
        '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
        { headers: { 'content-type': 'text/html' } },
      );
    const file = path.resolve(output, `.${pathname}`);
    return file.startsWith(output + path.sep)
      ? new Response(Bun.file(file))
      : new Response(null, { status: 404 });
  },
});
console.log(JSON.stringify({ url: server.url.toString(), artifact }));
if (process.argv.includes('--serve')) await new Promise(() => {});
const browser = await chromium.launch({
  headless: !process.argv.includes('--observe'),
  ...(process.argv.includes('--bundled-chromium') ? {} : { channel: 'chrome' }),
  chromiumSandbox: true,
});
if (process.argv.includes('--observe')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  await page.goto(server.url.toString());
  await page.evaluate(() => {
    document.title = '提示词 Markdown 发送核验';
  });
  console.log(JSON.stringify({ observing: true }));
  await new Promise<void>((resolve) => process.once('SIGINT', resolve));
  await browser.close();
  server.stop(true);
  process.exit(0);
}
const cases: unknown[] = [];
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
    const sans =
      '"Kite UI CJK", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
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
      prose: ['14px', '430', 22.75],
      heading: ['21px', '600', 28],
      label: ['14px', '600', 22.75],
      inlineCode: '12.88px',
      codeBlock: ['12px', '400', 20],
      quote: ['14px', '400', 22.75],
      table: ['14px', '430', 22.75],
      paragraphGap: 11.2,
      listGap: 11.2,
      item: 2,
      fits: true,
    });
    const table = reply.getByRole('region', { name: '表格' });
    const tableStyle = await table.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        frame: [style.borderTop, style.borderRight, style.borderBottom, style.borderLeft],
        radius: parseFloat(style.borderTopLeftRadius),
        column: getComputedStyle(element.querySelector('th + th')!).borderInlineStartWidth,
        headerRule: getComputedStyle(element.querySelector('thead th')!).borderBlockEnd,
        rowRule: getComputedStyle(element.querySelector('tbody tr + tr td')!).borderBlockStart,
        overflow: style.overflowX,
      };
    });
    assert.ok(tableStyle.frame.every((edge) => edge.startsWith('1px solid ')));
    assert.ok(tableStyle.radius > 0);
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
    const settingsHeading = page.locator('.desktop-settings-dialog .settings-page-heading').first();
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
    await page.setViewportSize({ width, height: 560 });
    await page.waitForFunction(() => {
      const bubble = document.querySelector('.message.user .user-message-body');
      return bubble?.getBoundingClientRect().height === 280;
    });
    const collapsed = await page
      .locator('.message.user .prompt-markdown-viewport')
      .evaluate((crop) => {
        const cutoff = crop.getBoundingClientRect().bottom;
        const range = document.createRange();
        const lines: DOMRect[] = [];
        const walker = document.createTreeWalker(crop, NodeFilter.SHOW_TEXT);
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
          if (!text.textContent?.trim()) continue;
          range.selectNodeContents(text);
          lines.push(...range.getClientRects());
        }
        const toggle = crop.parentElement!.querySelector('.prompt-markdown-toggle')!;
        return {
          fullLineVisible: lines.some((line) => line.bottom <= cutoff),
          partialLineVisible: lines.some((line) => line.top < cutoff && line.bottom > cutoff),
          buttonBelowProse: toggle.getBoundingClientRect().top > cutoff,
          backgroundImage: getComputedStyle(toggle.parentElement!).backgroundImage,
        };
      });
    assert.deepEqual(collapsed, {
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
    await page
      .getByRole('button', { name: /^选择模型，当前 / })
      .first()
      .click();
    await page.locator('[aria-label="选择模型 model-a"]').click();
    const picker = page.locator('[aria-label="模型与思考程度"]');
    if (await picker.isVisible()) await picker.press('Escape');
    await picker.waitFor({ state: 'detached' });
    await input.fill('首条消息失败后保留的草稿');
    await page.locator('.composer-action:not([disabled])').waitFor();
    const sessionRows = page.locator('.session-row');
    const before = await sessionRows.allTextContents();
    await input.press('Enter');
    await loading.waitFor();
    assert.equal(await alert.count(), 0);
    assert.equal(await sessionRows.count(), before.length + 1);
    await page.evaluate(() => window.promptSendFixture.publishFirstPreparation());
    await page.locator('.message.user.sending').waitFor();
    assert.equal(await sessionRows.count(), before.length + 1);
    assert.equal(await input.getAttribute('aria-label'), '新对话草稿');
    await page.evaluate(() => window.promptSendFixture.rejectFirst());
    await alert.waitFor();
    assert.match(await alert.innerText(), /消息未发送/);
    assert.equal(await loading.count(), 0);
    assert.equal(await input.getAttribute('aria-label'), '新对话草稿');
    assert.equal(await page.locator('.message.user').count(), 0);
    assert.equal(await transcriptNotices.count(), 0);
    assert.equal(await promptText(input), '首条消息失败后保留的草稿');
    assert.deepEqual(await sessionRows.allTextContents(), before);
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
async function verifySendingInput(theme: 'light' | 'dark', width: number) {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme: theme });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((theme) => localStorage.setItem('kite.desktop.theme', theme), theme);
  const observations = [];
  try {
    await page.goto(new URL(attachmentSending ? '?attachments' : '', server.url).toString());
    for (const first of [false, true]) {
      if (first) {
        await page.getByRole('button', { name: '新对话', exact: true }).click();
        await page.locator('[data-model-trigger]').click();
        await page
          .getByRole('button', { name: /^选择模型，当前 / })
          .first()
          .click();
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
        const frame = () => {
          const input = document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')!;
          const form = input.closest('form')!,
            style = getComputedStyle(input),
            formStyle = getComputedStyle(form);
          state.frames.push({
            same: input === original,
            preparationPage: !!form.closest('.new-conversation-page'),
            header: !!document.querySelector('.session-header'),
            value: input.value,
            submittedVisible: !!document.querySelector('.message.user.sending'),
            sendBusy: form.querySelector('.composer-action')?.getAttribute('aria-busy') === 'true',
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
      await input.press('Enter');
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
        await page.locator('.composer-action:not([aria-busy])').waitFor();
        assert.equal(await page.locator('.message.user.sending').count(), 0);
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
      if (!first) await page.evaluate(() => window.promptSendFixture.save());
      await page.evaluate(() => window.promptSendFixture.reply());
      await page.locator('.message.assistant').last().waitFor();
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
                same: boolean;
                preparationPage: boolean;
                header: boolean;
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
      if (first) {
        const observed = frames.findIndex(
          (frame) => frame.preparationPage && frame.userMessages === 1 && !frame.submittedVisible,
        );
        assert.ok(observed >= 0);
        assert.ok(
          frames.slice(observed).every((frame) => !frame.sendBusy && frame.userMessages === 1),
        );
      }
      assert.deepEqual(
        [...new Set(frames.map((frame) => frame.preparationPage))],
        first ? [true, false] : [false],
      );
      // The provisional title appears with the first user message, before selection settles.
      assert.ok(
        frames.every(
          (frame) => frame.header === (!frame.preparationPage || frame.userMessages === 1),
        ),
      );
      if (first) {
        assert.equal(frames[0]!.header, false);
        assert.ok(frames.some((frame) => frame.preparationPage && frame.header));
        assert.ok(
          frames.slice(frames.findIndex((frame) => frame.header)).every((frame) => frame.header),
        );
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
        'keyboard sending retains input focus through acknowledgement and history',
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
async function verifyPlanShortcut(first: boolean) {
  const width = first ? 480 : 1280;
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: first ? 'light' : 'dark',
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const input = page.locator('textarea.prompt-editor');
  const chip = page.getByRole('button', { name: '关闭计划模式', exact: true });
  const send = page.locator('.composer-action');
  const posts = () => page.evaluate(() => window.promptSendFixture.posts);
  const arm = async () => {
    await input.fill('/plan');
    await page.getByRole('option', { name: /\/plan/ }).waitFor();
    await input.press('Enter');
    await chip.waitFor();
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
    assert.equal(await chip.count(), 0, 'IME confirmation does not arm or send');
    assert.equal((await posts()).length, 0);
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await arm();
    assert.equal((await posts()).length, 0, 'a bare command with an attachment never submits');
    assert.equal(await attachment.count(), 1);
    assert.equal(
      await page.locator('[data-permission-trigger]').getAttribute('aria-label'),
      permission,
    );
    assert.ok(await chip.evaluate((node) => node.getBoundingClientRect().right <= innerWidth));
    await page.locator('.composer').screenshot({ path: path.join(artifact, `plan-${width}.png`) });

    if (first) {
      await chip.press('Space');
      await chip.waitFor({ state: 'detached' });
      assert.ok(await input.evaluate((node) => document.activeElement === node));
      await input.fill('/plan 首条计划任务');
      await input.press('Enter');
      assert.equal(await promptText(input), '首条计划任务');
      await chip.waitFor();
      assert.equal((await posts()).length, 0, 'a missing model gates sending, not local planning');
      await page.locator('[data-model-trigger]').click();
      await page
        .getByRole('button', { name: /^选择模型，当前 / })
        .first()
        .click();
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
      assert.equal(await chip.count(), 0);
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
      await chip.waitFor();
      await chip.press('Space');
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
    await chip.waitFor();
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
      await chip.waitFor();
      await input.press('Enter');
      assert.equal((await posts()).length, 1, 'unknown delivery never sends a second command');
      await chip.press('Space');
      await arm();
      await input.fill(nextDraft);
    }
    await page.evaluate(() => window.promptSendFixture.accept());
    await page.evaluate(() => window.promptSendFixture.save());
    await page.locator('.message.user:not(.sending)').getByText(task, { exact: true }).waitFor();
    assert.equal(await page.locator('.message.user').getByText(task, { exact: true }).count(), 1);
    assert.equal(await promptText(input), nextDraft);
    await chip.waitFor();
    if (first) {
      await page.getByRole('textbox', { name: '当前会话私有草稿' }).waitFor();
      assert.equal(await promptText(input), nextDraft);
      assert.equal(await chip.count(), 1, 'the preparation marker follows the created session');
    } else {
      await page.waitForFunction(
        (draft) => window.promptSendFixture.draft('a') === draft,
        nextDraft,
      );
      await page.reload();
      await input.waitFor();
      await chip.waitFor();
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
      await chip.waitFor();
      await chip.click();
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
      await chip.waitFor({ state: 'detached' });
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function verifyPromptScenarios() {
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
      await input.press('Control+a');
      await page.keyboard.insertText('相同草稿');
      await page.getByRole('button', { name: 'Session B', exact: true }).click();
      await page.waitForFunction(() => {
        const input = document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor');
        return input?.value === '相同草稿' && !input.readOnly;
      });
      await input.press('Control+z');
      assert.equal(await promptText(input), '相同草稿');
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
      await input.fill(original);
      await input.press('Control+a');
      await page.keyboard.insertText('临时替换样本');
      await input.press('Control+z');
      assert.equal(await promptText(input), original);
      await input.press('Control+y');
      assert.equal(await promptText(input), '临时替换样本');
      const edited = original.replace('| 12 |', '| 36 |');
      await input.fill(edited);
      await input.press('Control+End');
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
            const bounds = body.getBoundingClientRect();
            state.frames.push({
              width: bounds.width,
              height: bounds.height,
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

async function verifyReferences(theme: 'light' | 'dark', width: number) {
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

async function verifyCompression() {
  const page = await browser.newPage({
    viewport: { width: 800, height: 720 },
    colorScheme: 'dark',
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(new URL('?compression', server.url).href);
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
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
        id: 'manual-compression-' + runId,
        sessionId: 'a',
        runId,
        seq: String(BigInt(history.at(-1)!.seq) + 1n),
        role: 'system',
        status: 'complete',
        content: 'Context compression failed.',
        originCommandId: commandId,
        compression: {
          id: 'manual-compression-' + runId,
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

async function verifyInstallerText() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const input = page.locator('textarea.prompt-editor');
  const text = '/skill installer';
  const installer = page.getByRole('option', { name: /\/skill installer/ });
  try {
    await page.goto(server.url.toString());
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await input.fill('/');
    await page.getByRole('option', { name: /\/new/ }).waitFor();
    assert.equal(await installer.count(), 0);
    await input.fill(text);
    assert.equal(await input.inputValue(), text);
    assert.equal(await page.locator('.kite-marketplace').count(), 0);
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
    await input.press('Enter');
    const pending = page.locator('.message.user.sending .user-message-body');
    await pending.waitFor();
    assert.equal(await pending.innerText(), text);
    assert.equal(await input.inputValue(), '');
    assert.equal(await page.locator('.kite-marketplace').count(), 0);
    await page.evaluate(() => window.promptSendFixture.accept());
    await page.evaluate(() => window.promptSendFixture.save());
    const saved = page.locator('.message.user[data-message-id^="saved-"] .user-message-body');
    await saved.waitFor();
    assert.equal(await saved.innerText(), text);
    assert.equal(await page.locator('.message.user').count(), 1);
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 1);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function verifyMessageEdit(theme: 'light' | 'dark', width: number) {
  const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme: theme });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((value) => localStorage.setItem('kite.desktop.theme', value), theme);
  const screenshot = (phase: string) =>
    page.screenshot({ path: path.join(artifact, `${theme}-${width}-message-edit-${phase}.png`) });
  try {
    await page.goto(new URL('?message-edit', server.url).toString());
    const original = page.locator('[data-message-id="original-input"]');
    const originalReply = page.locator('[data-message-id="original-reply"]');
    await original.waitFor();
    await original.hover();
    const edit = original.getByRole('button', { name: '编辑并重发' });
    const toast = page.locator('.native-toast-card');
    await page.waitForFunction(() => {
      const metadata = document.querySelector('[data-message-id="original-input"] .message-meta');
      return metadata && Number(getComputedStyle(metadata).opacity) > 0.95;
    });
    await screenshot('reading');
    await page.evaluate(() => window.promptSendFixture.setMessageEditWork('run'));
    await edit.and(page.locator('[aria-disabled="true"]')).waitFor({ state: 'attached' });
    assert.equal(await toast.count(), 0);
    await edit.press('Enter');
    await toast.getByText('当前会话正在执行。请等这一轮结束后再重发。').waitFor();
    assert.equal(await original.getByRole('textbox', { name: '编辑用户消息' }).count(), 0);
    assert.equal(await edit.evaluate((element) => element === document.activeElement), true);
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
    await toast.getByRole('button', { name: '关闭提示' }).click();
    await page.evaluate(() => window.promptSendFixture.setMessageEditWork('idle'));
    await edit.click();
    const editor = original.getByRole('textbox', { name: '编辑用户消息' });
    assert.equal(await editor.inputValue(), '原始问题');
    assert.equal(await originalReply.isVisible(), true);
    assert.equal(await editor.evaluate((element) => element === document.activeElement), true);
    assert.equal(await original.locator('.message-meta').isVisible(), false);
    assert.equal(await editor.getAttribute('data-slot'), 'textarea');
    await editor.hover();
    const send = original.getByRole('button', { name: '发送', exact: true });
    const sendWidth = (await send.boundingBox())?.width;
    assert.equal(await send.getAttribute('data-slot'), 'button');
    assert.equal(await send.getAttribute('data-variant'), 'default');
    const sendColors = await send.evaluate((button) => {
      const style = getComputedStyle(button);
      const canvas = document.createElement('canvas').getContext('2d')!;
      canvas.fillStyle = style.getPropertyValue('--primary').trim();
      const primary = canvas.fillStyle;
      canvas.fillStyle = style.backgroundColor;
      return { actual: canvas.fillStyle, primary };
    });
    assert.equal(sendColors.actual, sendColors.primary);
    assert.equal(
      await original.evaluate(
        (element) =>
          Math.abs(
            element.getBoundingClientRect().width -
              element.closest('.reading-column')!.getBoundingClientRect().width,
          ) < 2,
      ),
      true,
    );
    await original.getByText('原消息附件.pdf').waitFor();
    assert.equal(await original.locator('form input[type="file"]').count(), 0);
    assert.equal(await original.locator('form').getByRole('button', { name: /^移除/ }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '编辑并重发' }).count(), 0);
    await screenshot('open');
    await editor.fill('取消的改写');
    await editor.press('Escape');
    await original.getByText('原始问题').waitFor();
    assert.equal(await originalReply.isVisible(), true);
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
    await edit.click();
    await editor.fill('已修改的问题');
    await original.getByText('原消息附件.pdf').waitFor();
    for (const [kind, reason] of [
      ['run', '当前会话正在执行'],
      ['child', '子 Agent 尚未结束'],
      ['job', '后台 Shell 尚未结束'],
      ['unknown', '当前会话有任务的结果待确认'],
    ] as const) {
      await page.evaluate((work) => window.promptSendFixture.setMessageEditWork(work), kind);
      const blocked = send.and(page.locator('[aria-disabled="true"]'));
      await blocked.waitFor({ state: 'attached' });
      const editorBefore = await editor.boundingBox();
      const sendBefore = await send.boundingBox();
      assert.equal(await toast.count(), 0);
      if (kind === 'run')
        await editor.evaluate((element) => (element as HTMLTextAreaElement).form!.requestSubmit());
      else if (theme === 'dark') await blocked.press('Enter');
      else await blocked.click({ force: true });
      await toast.getByText(reason, { exact: false }).waitFor();
      assert.equal(await original.getByRole('alert').count(), 0);
      assert.deepEqual(await editor.boundingBox(), editorBefore);
      assert.deepEqual(await send.boundingBox(), sendBefore);
      assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
      assert.equal(await editor.inputValue(), '已修改的问题');
      assert.equal(await originalReply.isVisible(), true);
      assert.equal(
        await original.getByRole('button', { name: '取消', exact: true }).isEnabled(),
        true,
      );
      if (kind === 'job') await screenshot('background-shell-blocked');
      await toast.getByRole('button', { name: '关闭提示' }).click();
      await page.evaluate(() => window.promptSendFixture.setMessageEditWork('idle'));
      await send.and(page.locator(':enabled:not([aria-disabled="true"])')).waitFor();
    }
    await send.click();
    assert.equal(await send.isDisabled(), true);
    await page.waitForFunction(() => {
      const button = document.querySelector('.message-edit-actions button[type="submit"]:disabled');
      return (
        window.promptSendFixture.posts.length === 1 &&
        button &&
        Number(getComputedStyle(button).opacity) < 0.7
      );
    });
    assert.equal(await originalReply.isVisible(), true);
    assert.equal(await send.getAttribute('aria-busy'), 'true');
    assert.equal(await send.locator('[data-slot="spinner"]').isVisible(), true);
    assert.equal((await send.boundingBox())?.width, sendWidth);
    await screenshot('pending');
    const failure = theme === 'dark' ? 'unsettled' : 'failed';
    if (failure === 'unsettled')
      await page.evaluate(() => window.promptSendFixture.settleMessageEdit('unsettled'));
    else await page.evaluate(() => window.promptSendFixture.settleMessageEdit('failed'));
    await toast
      .getByText(failure === 'unsettled' ? '原会话还有任务或消息尚未处理完' : '原附件已不可用', {
        exact: false,
      })
      .waitFor();
    assert.equal(await original.getByRole('alert').count(), 0);
    await originalReply.waitFor();
    assert.equal(await editor.inputValue(), '已修改的问题');
    await screenshot('failed');
    const cancelWaiting = theme === 'light';
    if (!cancelWaiting) await page.clock.install();
    await send.click();
    await page.waitForFunction(() => window.promptSendFixture.posts.length === 2);
    await toast.waitFor({ state: 'detached' });
    if (cancelWaiting) {
      await page.getByRole('button', { name: 'Session B', exact: true }).click();
      await original.waitFor({ state: 'detached' });
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
    }
    await send.locator('[data-slot="spinner"]').waitFor();
    assert.equal(await editor.inputValue(), '已修改的问题');
    if (cancelWaiting) await original.getByRole('button', { name: '取消', exact: true }).click();
    else await page.clock.fastForward(25_000);
    await toast.getByText('重发结果待确认。请点击「查询重发结果」。').waitFor();
    assert.equal(await send.count(), 0);
    assert.equal(await original.locator('[data-slot="spinner"]').count(), 0);
    assert.equal(await editor.inputValue(), '已修改的问题');
    await originalReply.waitFor();
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    await original.waitFor({ state: 'detached' });
    await page.evaluate(() => window.promptSendFixture.settleMessageEdit('unknown'));
    assert.equal(await toast.count(), 0);
    assert.equal(await original.count(), 0);
    assert.equal(
      await page.evaluate(() => window.promptSendFixture.messageEditSelectionPending()),
      false,
    );
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await originalReply.waitFor();
    await original.getByRole('button', { name: '查询重发结果' }).click();
    const methods = [
      'messageEdit.send',
      'messageEdit.send',
      ...(cancelWaiting ? ['messageEdit.cancel'] : []),
      'messageEdit.lookup',
    ];
    await page.waitForFunction(
      (count) => window.promptSendFixture.posts.length === count,
      methods.length,
    );
    const posts = await page.evaluate(() => window.promptSendFixture.posts);
    assert.deepEqual(
      posts.map((post) => post.method),
      methods,
    );
    const lookup = posts.at(-1);
    assert.ok(
      posts[0]?.method === 'messageEdit.send' &&
        posts[1]?.method === 'messageEdit.send' &&
        lookup?.method === 'messageEdit.lookup',
    );
    assert.deepEqual(Object.keys(posts[0]).sort(), [
      'commandId',
      'content',
      'generation',
      'messageId',
      'method',
      'modelId',
      'reasoningEffort',
      'sessionId',
    ]);
    assert.equal(posts[0].modelId, 'model-a');
    assert.equal(posts[0].reasoningEffort, 'medium');
    assert.notEqual(posts[0].commandId, posts[1].commandId);
    assert.equal(posts[1].commandId, lookup.commandId);
    const editHandoff = await page.evaluateHandle(() => {
      let bubble: HTMLElement | undefined;
      let position: number[] | undefined;
      let sampledSavedInput = false;
      let frame = 0;
      const issues = new Set<string>();
      const sample = () => {
        const messages = document.querySelectorAll<HTMLElement>(
          'article[data-message-id="original-input"], article[data-message-id="edited-input"]',
        );
        const message = messages[0];
        if (
          message?.querySelector('.user-message-body')?.textContent === '已修改的问题' &&
          !message.closest('[inert]')
        ) {
          bubble ??= message;
          if (message !== bubble) issues.add('replacement remounted');
          if (messages.length !== 1) issues.add('replacement duplicated');
          if (message.dataset.messageId === 'edited-input') sampledSavedInput = true;
          if (!document.querySelector('[data-message-id="edited-reply"]')) {
            const { x, y, width, height } = message.getBoundingClientRect();
            position ??= [x, y, width, height];
            if (
              [x, y, width, height].some((value, index) => Math.abs(value - position![index]!) > 1)
            )
              issues.add('replacement moved before the new reply');
            if (document.querySelector('.agent-turn[data-turn-status="completed"]'))
              issues.add('old turn reappeared');
          }
        } else if (bubble) {
          issues.add('replacement disappeared');
        }
        frame = requestAnimationFrame(sample);
      };
      frame = requestAnimationFrame(sample);
      return () => {
        cancelAnimationFrame(frame);
        return { issues: [...issues], sampledSavedInput };
      };
    });
    const edited = page.locator('[data-message-id="edited-input"]');
    if (theme === 'light') {
      await page.evaluate(() => window.promptSendFixture.publishMessageEditInput());
      await edited.waitFor();
      assert.equal(await originalReply.count(), 0);
    }
    await page.evaluate(() => window.promptSendFixture.settleMessageEdit('applied'));
    await page.waitForFunction(() => window.promptSendFixture.messageEditSelectionPending());
    if (theme === 'dark') {
      await originalReply.waitFor({ state: 'detached' });
      await original.getByText('已修改的问题').waitFor();
      await original.getByText('原消息附件.pdf').waitFor();
      await page.evaluate(async () => {
        window.promptSendFixture.publishMessageEditPrefix();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      });
      assert.equal(await original.getByText('已修改的问题').count(), 1);
      assert.equal(await original.getByText('原消息附件.pdf').count(), 1);
      await page.evaluate(() => window.promptSendFixture.publishMessageEditInput());
    }
    await edited.waitFor();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    assert.equal(await originalReply.count(), 0);
    assert.equal(await page.locator('[data-message-id="original-guidance"]').count(), 0);
    assert.equal(
      await page.locator('.agent-turn[data-turn-status="completed"]').count(),
      0,
      'the previous turn must not reappear when the saved input arrives ahead of Run metadata',
    );
    await page.evaluate(() => window.promptSendFixture.releaseMessageEditSelection());
    const reply = page.locator('[data-message-id="edited-reply"]');
    await edited.waitFor();
    assert.equal(await originalReply.count(), 0);
    await edited.getByText('原消息附件.pdf').waitFor();
    await reply.waitFor();
    assert.equal(await edited.count(), 1);
    assert.equal(await edited.innerText().then((value) => value.includes('已修改的问题')), true);
    assert.ok(
      await edited.evaluate(
        (element) =>
          !!(
            element.compareDocumentPosition(
              document.querySelector('[data-message-id="edited-reply"]')!,
            ) & Node.DOCUMENT_POSITION_FOLLOWING
          ),
      ),
    );
    assert.deepEqual(await editHandoff.evaluate((finish) => finish()), {
      issues: [],
      sampledSavedInput: true,
    });
    await editHandoff.dispose();
    await screenshot('original-session-updated');
    const sourceReturn = await page.evaluateHandle(() => {
      let editorReappeared = false;
      const observer = new MutationObserver(() => {
        editorReappeared ||= !!document.querySelector(
          '[data-message-id="original-input"] .message-edit-form',
        );
      });
      observer.observe(document.body, { childList: true, subtree: true });
      return {
        finish() {
          observer.disconnect();
          return editorReappeared;
        },
      };
    });
    const sessions = page.locator('button.session-row');
    assert.equal(await sessions.count(), 2);
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    await edited.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await edited.waitFor();
    await reply.waitFor();
    assert.equal(await sourceReturn.evaluate((observation) => observation.finish()), false);
    await sourceReturn.dispose();
    assert.equal(await edited.getByText('原消息附件.pdf').count(), 1);
    assert.equal(await original.count(), 0);
    assert.equal(await originalReply.count(), 0);
    assert.equal(await page.locator('[data-message-id="original-guidance"]').count(), 0);
    await page.reload();
    if (!(await edited.isVisible()))
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await edited.waitFor();
    assert.equal(await originalReply.count(), 0);
    assert.equal(await sessions.count(), 2);

    const editAgain = edited.getByRole('button', { name: '编辑并重发', exact: true });
    const currentEditor = edited.getByRole('textbox', { name: '编辑用户消息' });
    const composer = page.getByRole('textbox', { name: '当前会话私有草稿', exact: true });
    const sendNew = page.getByRole('button', { name: '发送明确的新轮次', exact: true });
    const beforeNewSend = await page.evaluate(() => window.promptSendFixture.posts.length);
    await editAgain.click();
    await currentEditor.fill('尚未提交的行内编辑');
    await composer.fill('来自主输入框的新消息');
    await sendNew.and(page.locator(':enabled')).waitFor();
    if (theme === 'dark') await composer.press('Enter');
    else await sendNew.click();
    await page.waitForFunction(
      (count) => window.promptSendFixture.posts.length === count + 1,
      beforeNewSend,
    );
    const newMessage = await page.evaluate(() => window.promptSendFixture.posts.at(-1));
    assert.ok(newMessage?.method === 'submit' && newMessage.intent.kind === 'run.start');
    assert.equal(newMessage.intent.content, '来自主输入框的新消息');
    await currentEditor.waitFor({ state: 'detached' });
    await edited.getByText('已修改的问题').waitFor();
    await reply.waitFor();
    if (theme === 'dark')
      assert.equal(await composer.evaluate((element) => element === document.activeElement), true);

    await page.evaluate(() => window.promptSendFixture.reject());
    await page.locator('.composer-action:not([aria-busy])').waitFor();
    await currentEditor.waitFor({ state: 'detached' });
    await editAgain.click();
    assert.equal(await currentEditor.inputValue(), '已修改的问题');
    await currentEditor.press('Escape');
    assert.deepEqual(errors, []);
  } catch (error) {
    await screenshot('exception').catch(() => {});
    console.error(
      JSON.stringify({
        errors,
        message: await page
          .locator('[data-message-id="original-input"]')
          .allTextContents()
          .catch(() => []),
      }),
    );
    throw error;
  } finally {
    await page.close();
  }
}

async function verifyMessageFork(theme: 'dark' | 'light') {
  const page = await browser.newPage({
    colorScheme: theme,
    viewport: { width: theme === 'dark' ? 1600 : 800, height: 850 },
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((value) => localStorage.setItem('kite.desktop.theme', value), theme);
  try {
    await page.goto(new URL('?message-fork', server.url).toString());
    const input = page.locator('[data-message-id="original-input"]');
    const reply = page.locator('[data-message-id="original-reply"]');
    const later = page.locator('[data-message-id="later-input"]');
    const divider = page.locator('[data-fork-divider]:visible');
    const openSource = divider.getByRole('button', { name: '从聊天中继续', exact: true });
    const target = reply;
    const submit = target.getByRole('button', { name: '从此处创建分支' });
    const model = page.getByRole('button', { name: '模型：Model A，思考程度：高', exact: true });
    const permission = page.getByRole('button', { name: /自动审核/ });
    const copyThenFork =
      'footer.message-meta > button[aria-label="复制本轮Agent回复"] + button[data-message-fork]';
    const summary = page.locator('#session-environment-information');
    const environment = summary.getByRole('heading', { name: '环境', exact: true });
    const mode = theme === 'dark' ? 'docked' : 'overlay';
    const summaryPanel = page.locator('.client-main-panel');
    const visibleSummary = page.locator(`[data-environment-mode="${mode}"]`).locator(summary);
    await later.waitFor();
    await model.waitFor();
    assert.equal(await divider.count(), 0);
    const folder = summary.getByRole('button', { name: 'Workspace，在文件管理器中打开' });
    const originalProcess = page.getByRole('button', { name: /^用时/ });
    await originalProcess.waitFor();
    assert.equal(await originalProcess.getAttribute('aria-expanded'), 'false');
    await input.getByText('分支附件.pdf', { exact: true }).waitFor();
    await input.hover();
    assert.equal(await input.getByRole('button', { name: '从此处创建分支' }).count(), 0);
    await input.getByRole('button', { name: '编辑并重发' }).waitFor();
    await input.getByRole('button', { name: '编辑并重发' }).click();
    const editDraft = page.getByRole('textbox', { name: '编辑用户消息' });
    await editDraft.fill('会话 A 的编辑草稿');
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    const otherInput = page.locator('[data-message-id="other-input"]');
    await otherInput.hover();
    const otherEdit = otherInput.getByRole('button', { name: '编辑并重发' });
    const otherFork = page
      .locator('[data-message-id="other-reply"]')
      .getByRole('button', { name: '从此处创建分支' });
    await otherFork.waitFor();
    assert.equal(await otherEdit.isEnabled(), true);
    assert.equal(await otherFork.isEnabled(), true);
    await otherEdit.click();
    await editDraft.fill('会话 B 的编辑草稿');
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await editDraft.waitFor();
    assert.equal(await editDraft.inputValue(), '会话 A 的编辑草稿');
    await input.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await later.getByRole('button', { name: '从此处创建分支' }).count(), 0);
    assert.equal(
      await page
        .locator('[data-message-id="original-intermediate"]')
        .getByRole('button', { name: '从此处创建分支' })
        .count(),
      0,
    );
    assert.equal(await page.getByRole('button', { name: '从此处创建分支' }).count(), 1);
    await reply.locator(copyThenFork).waitFor({ state: 'attached' });
    if (theme === 'light') await page.getByRole('button', { name: '显示会话摘要' }).click();
    await visibleSummary.waitFor();
    await environment.waitFor();
    await summary.locator('[title="5678 / 8000 tokens"]').waitFor();
    const originalDirectory = await folder.textContent();
    assert.match(originalDirectory ?? '', /workspace/);
    await submit.focus();
    assert.equal(await submit.getAttribute('data-slot'), 'button');
    assert.equal(await submit.evaluate((button) => document.activeElement === button), true);
    if (theme === 'dark') await submit.press('Enter');
    else await submit.click();
    await submit.locator('[data-slot="spinner"]').waitFor();
    assert.equal(await submit.getAttribute('aria-busy'), 'true');
    assert.equal(await submit.isDisabled(), true);
    assert.equal(await reply.count(), 1);
    assert.equal(await later.count(), 1);
    const sourceRow = page.getByRole('button', { name: 'Session A', exact: true });
    const otherRow = page.getByRole('button', { name: 'Session B', exact: true });
    await sourceRow.and(page.locator(':not([aria-keyshortcuts])')).waitFor({ state: 'attached' });
    await sourceRow.press('Shift+F10');
    assert.equal(
      await page.getByRole('menu', { name: 'Session A 更多操作', exact: true }).count(),
      0,
    );
    await otherRow.press('Shift+F10');
    const otherMenu = page.getByRole('menu', { name: 'Session B 更多操作', exact: true });
    await otherMenu.waitFor();
    await page.keyboard.press('Escape');
    await otherMenu.waitFor({ state: 'hidden' });
    assert.equal(await visibleSummary.isVisible(), true);
    assert.equal(await environment.isVisible(), true);
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-pending.png`) });
    if (theme === 'dark') {
      await page.getByRole('button', { name: 'Session B', exact: true }).click();
      await target.waitFor({ state: 'detached' });
      await page.evaluate(() => window.promptSendFixture.settleMessageFork('unknown'));
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
    } else {
      await page.evaluate(() => window.promptSendFixture.settleMessageFork('unknown'));
    }
    const query = target.getByRole('button', { name: '查询分支创建结果' });
    await query.click();
    await query.locator('[data-slot="spinner"]').waitFor();
    assert.equal(await visibleSummary.isVisible(), true);
    const bounds = await summary.boundingBox();
    assert.ok(bounds);
    const monitor = await summaryPanel.evaluateHandle((panel) => {
      let disappeared = false;
      const observer = new MutationObserver(() => {
        const mode = panel.getAttribute('data-environment-mode');
        if (!mode || mode === 'closed' || !panel.querySelector('#session-environment-information'))
          disappeared = true;
      });
      observer.observe(panel, { attributes: true, childList: true });
      return () => {
        observer.disconnect();
        return disappeared;
      };
    });
    await page.evaluate(() => window.promptSendFixture.settleMessageFork('applied'));
    await page.waitForFunction(() => window.promptSendFixture.messageForkSelectionPending());
    await environment.waitFor({ state: 'detached' });
    assert.equal(await visibleSummary.isVisible(), true);
    assert.equal(await summary.getAttribute('aria-busy'), 'true');
    assert.equal(await page.getByRole('button', { name: 'First Session', exact: true }).count(), 0);
    const loadingBounds = await summary.boundingBox();
    assert.equal(loadingBounds?.x, bounds.x);
    assert.equal(loadingBounds?.width, bounds.width);
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-handoff.png`) });
    await page.evaluate(() => window.promptSendFixture.releaseMessageForkSelection());
    const branchInput = page.locator('[data-message-id="fork-original-input"]');
    const branchReply = page.locator('[data-message-id="fork-original-reply"]');
    const copyLabel = { name: '复制本轮Agent回复', exact: true };
    const branchCopy = branchReply.getByRole('button', copyLabel);
    const process = page.getByRole('button', { name: /^处理过程，/ });
    await branchInput.waitFor();
    assert.equal(await page.locator('[data-message-id="fork-later-input"]').count(), 0);
    await branchReply.waitFor();
    await model.waitFor();
    await permission.waitFor();
    await environment.waitFor();
    await summary.locator('[title="1242 / 8000 tokens"]').waitFor();
    await openSource.waitFor();
    assert.equal(await divider.count(), 1);
    const replyBounds = (await branchReply.boundingBox())!;
    assert.ok((await divider.boundingBox())!.y >= replyBounds.y + replyBounds.height);
    assert.equal(await visibleSummary.isVisible(), true);
    assert.equal(await monitor.evaluate((stop) => stop()), false);
    await monitor.dispose();
    const posts = await page.evaluate(() => window.promptSendFixture.posts);
    assert.deepEqual(
      posts.map((request) => request.method),
      ['session.message.fork', 'lookupSessionMutation'],
    );
    assert.ok(posts[0]?.method === 'session.message.fork');
    assert.equal(posts[0].messageId, 'original-reply');
    assert.deepEqual(posts[0].modelSelection, { modelId: 'model-a', reasoningEffort: 'high' });
    await process.waitFor();
    assert.equal(await process.count(), 1);
    assert.equal(await process.getAttribute('aria-expanded'), 'false');
    await branchCopy.waitFor();
    await branchReply.locator(copyThenFork).waitFor({ state: 'attached' });
    assert.equal(
      await page
        .locator('[data-message-id="fork-original-intermediate"]')
        .getByRole('button', copyLabel)
        .count(),
      0,
    );
    assert.equal(await folder.textContent(), originalDirectory);
    await branchInput.getByText('分支附件.pdf', { exact: true }).waitFor();
    await branchInput.getByRole('button', { name: '预览图片：分支图片.png' }).waitFor();
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-applied.png`) });
    await folder.click();
    await process.click();
    assert.equal(await process.getAttribute('aria-expanded'), 'true');
    const processContent = page.locator('.agent-turn-content');
    await processContent.waitFor();
    await processContent.evaluate(async (element) => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await Promise.allSettled(
        element
          .getAnimations({ subtree: true })
          .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity)
          .map((animation) => animation.finished),
      );
    });
    assert.match((await processContent.textContent()) ?? '', /读取/);
    assert.ok(((await processContent.boundingBox())?.height ?? 0) >= 24);
    assert.equal(await branchReply.isVisible(), true);
    assert.equal(await branchInput.getByText('分支附件.pdf', { exact: true }).isVisible(), true);
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-expanded.png`) });
    await process.click();
    assert.equal(await process.getAttribute('aria-expanded'), 'false');
    await processContent.waitFor({ state: 'hidden' });
    await branchCopy.click();
    assert.deepEqual(await page.evaluate(() => window.promptSendFixture.copiedForkReplies), [
      '原始回复\n\n[核验文件](src/report.md)',
    ]);
    await branchReply.getByText('核验文件', { exact: true }).click();
    const fileRequests = await page.evaluate(() => window.promptSendFixture.forkFileRequests);
    assert.ok(
      fileRequests.some(
        (request) =>
          request.method === 'workspace.openFolder' &&
          request.executionRootRevision === 'shared-checkout',
      ),
    );
    assert.ok(
      fileRequests.some(
        (request) =>
          request.method === 'messageFile.open' &&
          request.messageId === 'fork-original-reply' &&
          request.path === 'src/report.md',
      ),
    );
    assert.ok(
      fileRequests.some(
        (request) =>
          request.method === 'input.image.open' && request.messageId === 'fork-original-input',
      ),
    );
    const hideSummary = page.getByRole('button', { name: '隐藏会话摘要', exact: true });
    if (theme === 'light' && (await hideSummary.isVisible())) await hideSummary.click();
    await divider.locator('button:enabled').waitFor();
    assert.equal(
      await openSource.evaluate((button) => getComputedStyle(button).backgroundColor),
      'rgba(0, 0, 0, 0)',
    );
    assert.equal(
      await openSource.evaluate((button) => getComputedStyle(button).color),
      await branchReply
        .getByText('核验文件', { exact: true })
        .evaluate((link) => getComputedStyle(link).color),
    );
    await page.screenshot({ path: path.join(artifact, `${theme}-fork-divider.png`) });
    await openSource.press('Enter');
    await later.waitFor();
    assert.equal(await reply.count(), 1);
    assert.equal(await divider.count(), 0);
    await page.reload();
    await page.getByRole('button', { name: 'First Session', exact: true }).click();
    await branchReply.waitFor();
    await branchCopy.waitFor();
    await model.waitFor();
    await permission.waitFor();
    await openSource.waitFor();
    assert.equal(await divider.count(), 1);
    await process.waitFor();
    assert.equal(await process.getAttribute('aria-expanded'), 'false');
    await branchInput.getByText('分支附件.pdf', { exact: true }).waitFor();
    await branchInput.getByRole('button', { name: '预览图片：分支图片.png' }).waitFor();
    if (theme === 'light') await page.getByRole('button', { name: '显示会话摘要' }).click();
    await folder.waitFor();
    await summary.locator('[title="1242 / 8000 tokens"]').waitFor();
    assert.equal(await folder.textContent(), originalDirectory);
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-reopened.png`) });
    // Reselecting the same route leaves the inherited effort active even though the choice has no explicit effort.
    await model.click();
    await page.getByRole('button', { name: /^选择模型，当前 / }).click();
    await page.locator('[aria-label="选择模型 model-a"]').click();
    await page.locator('[aria-label="模型与思考程度"]').press('Escape');
    await model.waitFor();
    const nestedFork = branchReply.getByRole('button', { name: '从此处创建分支' });
    await nestedFork.press('Enter');
    await nestedFork.locator('[data-slot="spinner"]').waitFor();
    const nestedRequest = await page.evaluate(() => window.promptSendFixture.posts.at(-1));
    assert.ok(nestedRequest?.method === 'session.message.fork');
    assert.deepEqual(nestedRequest.modelSelection, { modelId: 'model-a', reasoningEffort: 'high' });
    await page.evaluate(() => window.promptSendFixture.settleMessageFork('applied'));
    await page
      .locator('[data-message-id="fork-fork-original-reply"]')
      .getByRole('button', copyLabel)
      .waitFor();
    await model.waitFor();
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-nested-effort.png`) });
    assert.equal(await page.locator('[data-message-id="fork-fork-later-input"]').count(), 0);
    await process.waitFor();
    await openSource.waitFor();
    const branchPrompt = '二级分支自己的新输入';
    const dividerNode = await divider.elementHandle();
    const assertDividerBeforeInput = async () => {
      assert.equal(await divider.count(), 1);
      assert.equal(
        await dividerNode!.evaluate((node, prompt) => {
          const input = [...node.parentElement!.querySelectorAll('article.message.user')].find(
            (message) => message.textContent?.includes(prompt),
          );
          return (
            !!input && !!(node.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING)
          );
        }, branchPrompt),
        true,
      );
    };

    await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).fill(branchPrompt);
    await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
    await page.waitForFunction(() => window.promptSendFixture.phase() === 'sending');
    await page.locator('article.message.user').filter({ hasText: branchPrompt }).waitFor();
    await assertDividerBeforeInput();
    await page.evaluate(() => window.promptSendFixture.accept());
    await assertDividerBeforeInput();
    await page.evaluate(() => window.promptSendFixture.save());
    await assertDividerBeforeInput();
    await page.evaluate(() => window.promptSendFixture.reply());
    const ownReply = page.locator('article.message.assistant').filter({ hasText: branchPrompt });
    const ownFork = ownReply.getByRole('button', { name: '从此处创建分支', exact: true });
    const ownReplyId = await ownReply.getAttribute('data-message-id');
    assert.ok(ownReplyId);
    await assertDividerBeforeInput();
    await dividerNode?.dispose();
    await ownFork.press('Enter');
    await ownFork.locator('[data-slot="spinner"]').waitFor();
    await page.evaluate(() => window.promptSendFixture.settleMessageFork('applied'));
    const inheritedOwnReply = page.locator(`[data-message-id="fork-${ownReplyId}"]`);
    await inheritedOwnReply.getByRole('button', copyLabel).waitFor();
    await page.getByRole('button', { name: '预览图片：分支图片.png' }).waitFor();
    assert.equal(await ownReply.count(), 1);
    const lastFork = await page.evaluate(() => window.promptSendFixture.posts.at(-1));
    assert.ok(lastFork?.method === 'session.message.fork');
    assert.equal(lastFork.sessionId, 'message-fork-nested');
    assert.equal(lastFork.messageId, ownReplyId);
    await openSource.click();
    await ownReply.waitFor();
    await inheritedOwnReply.waitFor({ state: 'hidden' });
    await openSource.click();
    await page.waitForFunction(
      () => window.promptSendFixture.forkSelections().at(-1) === 'message-fork',
    );
    await branchReply.waitFor();
    await ownReply.waitFor({ state: 'hidden' });
    await page.evaluate(() => window.promptSendFixture.deleteForkSource('a'));
    const unavailable = divider.getByRole('button', { name: '来源会话不可用', exact: true });
    await unavailable.waitFor();
    assert.equal(await unavailable.isDisabled(), true);
    assert.equal(await branchReply.isVisible(), true);
    assert.equal(await divider.count(), 1);
    assert.deepEqual(errors, []);
  } catch (error) {
    await page.screenshot({ path: path.join(artifact, `${theme}-message-fork-failure.png`) });
    throw error;
  } finally {
    await page.close();
  }
}

declare global {
  interface Window {
    queuedGuidanceFrames: { ordinary: boolean; queued: number; displayed: number }[];
  }
}

async function verifyQueuedGuidance(mode: 'active' | 'finishing') {
  const page = await browser.newPage({ viewport: { width: 1040, height: 700 } });
  const body = '引导发送逐帧验证 雪🙂';
  const nextDraft = '继续编写的草稿';
  try {
    await page.goto(new URL(`?guidance=${mode}`, server.url).href);
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    const input = page.locator('textarea.prompt-editor');
    const queued = page.locator('[data-queued-prompt]').filter({ hasText: body });
    const displayed = page.locator('.message.user').filter({ hasText: body });
    const guide = queued.getByRole('button', { name: '引导发送排队消息' });
    await page.getByText('原始回复', { exact: true }).waitFor();
    await input.fill(body);
    await page.locator('.composer-action:not([disabled])').waitFor();
    await page.evaluate((body) => {
      window.queuedGuidanceFrames = [];
      const frame = () => {
        const count = (selector: string) =>
          [...document.querySelectorAll<HTMLElement>(selector)].filter(
            (node) => node.getClientRects().length && node.textContent?.includes(body),
          ).length;
        window.queuedGuidanceFrames.push({
          ordinary: !window.promptSendFixture.posts.some(
            ({ method }) => method === 'input.queue.steer',
          ),
          queued: count('[data-queued-prompt]'),
          displayed: count('.message.user'),
        });
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }, body);
    await input.press('Enter');
    await page.waitForFunction(() =>
      window.promptSendFixture.posts.some(({ method }) => method === 'submit'),
    );
    await page.waitForFunction(() => window.queuedGuidanceFrames.length > 4);
    assert.equal(await displayed.count(), 0);
    await page.evaluate(() => window.promptSendFixture.publishQueuedGuidance());
    await queued.waitFor();
    await input.fill(nextDraft);
    await guide.click();
    await displayed.waitFor();
    await page.waitForFunction(() =>
      window.queuedGuidanceFrames.some((frame) => !frame.ordinary && frame.displayed === 1),
    );
    assert.equal(await queued.count(), 0);
    await page.screenshot({ path: path.join(artifact, `guidance-${mode}-pending.png`) });
    await page.evaluate(() => {
      window.promptSendFixture.accept();
      window.promptSendFixture.settleGuidance();
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    assert.equal(await displayed.count(), 1);
    const preview = await displayed.elementHandle();
    await page.evaluate(() => window.promptSendFixture.saveGuidance());
    await page
      .locator(
        mode === 'active' ? '[data-message-id="saved-guide"]' : '[data-message-id="saved-1"]',
      )
      .waitFor();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    if (mode === 'active')
      assert.equal(await displayed.evaluate((node, previous) => node === previous, preview), true);
    assert.equal(await promptText(input), nextDraft);
    const frames = await page.evaluate(() => window.queuedGuidanceFrames);
    assert.ok(frames.some(({ ordinary, queued }) => ordinary && queued === 1));
    assert.ok(frames.filter(({ ordinary }) => ordinary).every(({ displayed }) => displayed === 0));
    const firstGuidance = frames.findIndex(
      ({ ordinary, displayed }) => !ordinary && displayed === 1,
    );
    assert.ok(firstGuidance >= 0);
    assert.ok(
      frames.slice(firstGuidance).every(({ queued, displayed }) => queued === 0 && displayed === 1),
      JSON.stringify(frames.slice(firstGuidance)),
    );
    assert.deepEqual(
      await page.evaluate(() => window.promptSendFixture.posts.map(({ method }) => method)),
      ['submit', 'input.queue.steer'],
    );
    await page.screenshot({ path: path.join(artifact, `guidance-${mode}-saved.png`) });
  } finally {
    await page.close();
  }
}

try {
  if (process.argv.includes('--guidance')) {
    await verifyQueuedGuidance('active');
    await verifyQueuedGuidance('finishing');
    console.log(JSON.stringify({ guidanceCases: 2, artifact }));
  } else if (process.argv.includes('--message-fork')) {
    await verifyMessageFork('dark');
    await verifyMessageFork('light');
    console.log(JSON.stringify({ messageForkCases: 2, artifact }));
  } else if (process.argv.includes('--message-edit')) {
    await verifyMessageEdit('dark', 1280);
    await verifyMessageEdit('light', 800);
    console.log(JSON.stringify({ messageEditCases: 2, artifact }));
  } else if (process.argv.includes('--installer-text')) {
    await verifyInstallerText();
    console.log(JSON.stringify({ installerTextCases: 1, artifact }));
  } else if (process.argv.includes('--compression')) {
    await verifyCompression();
    console.log(JSON.stringify({ compressionCases: 1, artifact }));
  } else if (process.argv.includes('--plan')) {
    await verifyPlanShortcut(false);
    await verifyPlanShortcut(true);
    console.log(JSON.stringify({ planCases: 2, artifact }));
  } else if (process.argv.includes('--references')) {
    await verifyReferences('dark', 1280);
    await verifyReferences('light', 480);
    console.log(JSON.stringify({ referenceCases: 2, artifact }));
  } else if (process.argv.includes('--reply-metadata')) {
    console.log(JSON.stringify({ ...(await verifyReplyMetadata(browser, server.url)), artifact }));
  } else if (historyIsolation)
    console.log(
      JSON.stringify({
        ...(await verifyHistoryIsolation(browser, server.url, artifact)),
        artifact,
      }),
    );
  else await verifyPromptScenarios();
} finally {
  await browser.close();
  server.stop(true);
}
