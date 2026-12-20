import assert from 'node:assert/strict';
import path from 'node:path';
import { artifact, report, toolDetails } from './native-aggregation-session.fixture';

export async function verifyDetails(sample: {
  theme: 'light' | 'dark';
  width: number;
  page: import('playwright').Page;
  errors: string[];
  cdp: import('playwright').CDPSession;
  screenshotFrames: number;
  stage: (name: string, perform?: () => void) => Promise<void>;
  commandPreviewGeometry: (
    item: import('playwright').Locator,
  ) => Promise<{ height: number; lineHeight: number; scrollHeight: number }>;
  iconChecks: unknown[];
  defaultIcon: (
    name: string,
    icon: import('playwright').Locator,
    control: import('playwright').Locator,
    hit: { width?: number; height?: number; minHeight?: number },
  ) => Promise<void>;
}) {
  const { theme, width } = sample;
  const { page, errors, cdp, stage, commandPreviewGeometry, iconChecks, defaultIcon } = sample;
  const inspectFade = (scroll: ReturnType<typeof page.locator>) =>
    scroll.evaluate((node) => {
      const style = getComputedStyle(node);
      const length = (value: string) => {
        const probe = document.createElement('span');
        probe.style.cssText =
          'position:absolute;visibility:hidden;pointer-events:none;width:1px;top:0';
        probe.style.height = value;
        node.append(probe);
        const pixels = probe.getBoundingClientRect().height;
        probe.remove();
        return pixels;
      };
      return {
        top: length(style.getPropertyValue('--scroll-fade-t')),
        bottom: length(style.getPropertyValue('--scroll-fade-b')),
        mask: style.maskImage,
        slot: node.getAttribute('data-slot'),
      };
    });
  const shell = page.locator('.conversation .shell-activity').first();
  await shell.locator(':scope > .tool-activity-summary').click();
  const output = shell.getByRole('region', { name: 'Shell 执行输出', exact: true });
  await output.waitFor();
  await stage('island-shell-open');
  const shellSummary = shell.locator(':scope > .tool-activity-summary');
  await defaultIcon(
    'tool disclosure',
    shellSummary.locator('.tool-activity-chevron'),
    shellSummary,
    { height: 32 },
  );
  const shellTitle = await shellSummary.locator('[data-slot="trace-title"]').boundingBox();
  const shellChevron = await shellSummary.locator('.tool-activity-chevron').boundingBox();
  assert.ok(shellTitle && shellChevron);
  assert.equal(shellChevron.x - (shellTitle.x + shellTitle.width), 6);
  await defaultIcon('tool marker', shellSummary.locator('.tool-activity-kind-icon'), shellSummary, {
    height: 32,
  });
  const copyHit = shell.locator('.shell-output-header [data-slot="code-block-copy-button"]');
  await defaultIcon('Shell copy', copyHit.locator('svg'), copyHit, { width: 24, height: 24 });
  const sendHit = page.locator('.composer-action').first();
  await defaultIcon('composer action', sendHit.locator(':scope > svg'), sendHit, {
    width: 32,
    height: 32,
  });
  assert.equal(
    await output.locator('.shell-command-text').count(),
    0,
    'Shell command remained inside the scrolling output',
  );
  const commandHeader = shell.locator('.shell-output-header');
  const headerBorder = await commandHeader.evaluate(
    (node) => getComputedStyle(node).borderBottomWidth,
  );
  assert.equal(headerBorder, '0px', 'Shell Header retained an internal bottom border');
  const headerBeforeScroll = await commandHeader.boundingBox();
  await commandPreviewGeometry(shell);
  const readStandaloneGeometry = () =>
    shell.evaluate((node) => {
      const measure = (element: Element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          tag: element.tagName,
          className: element.className,
          box: [box.x, box.y, box.width, box.height],
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          minWidth: style.minWidth,
          width: style.width,
          overflowX: style.overflowX,
          display: style.display,
          inlineStyle: element.getAttribute('style'),
        };
      };
      const ancestors = [];
      for (let current: Element | null = node; current; current = current.parentElement)
        ancestors.push(measure(current));
      return {
        ancestors,
        row: measure(node.querySelector(':scope > .tool-activity-summary')!),
        card: measure(node.querySelector('.shell-output')!),
        chevron: measure(node.querySelector('.tool-activity-chevron')!),
        clip: measure(node.closest('.conversation-viewport')!),
        viewportWidth: innerWidth,
      };
    });
  const standaloneGeometry = await readStandaloneGeometry();
  assert.equal(
    standaloneGeometry.card.box[2],
    width === 1280 ? 740 : 529,
    'icon change shrank Shell card',
  );
  await Bun.write(
    path.join(artifact, `${theme}-${width}-standalone-shell-geometry.json`),
    JSON.stringify(standaloneGeometry, null, 2),
  );
  for (const [name, geometry] of Object.entries({
    row: standaloneGeometry.row,
    card: standaloneGeometry.card,
    chevron: standaloneGeometry.chevron,
  })) {
    const [x, , width] = geometry.box;
    const [clipX, , clipWidth] = standaloneGeometry.clip.box;
    assert.ok(
      x! >= clipX! - 1 && x! + width! <= clipX! + clipWidth! + 1,
      `standalone Shell ${name} clipped by conversation viewport: ${JSON.stringify(standaloneGeometry)}`,
    );
  }
  const readScroll = () =>
    output.evaluate((node) => ({
      top: node.scrollTop,
      height: node.clientHeight,
      total: node.scrollHeight,
      left: node.scrollLeft,
      width: node.clientWidth,
      wide: node.scrollWidth,
      slot: node.getAttribute('data-slot'),
    }));
  const initial = await readScroll();
  const initialFade = await inspectFade(output);
  assert.equal(initial.slot, 'scroll-area-viewport', 'Shell retained the pre as scroll owner');
  assert.ok(
    initial.height <= 256.5 && initial.total > initial.height,
    'Shell viewport cap or scroll range differs',
  );
  assert.ok(
    initial.total - initial.height - initial.top <= 1,
    'Shell did not initially follow latest output',
  );
  assert.ok(
    initialFade.mask !== 'none' && initialFade.top > 0 && initialFade.bottom === 0,
    'Shell initial fade did not match latest position',
  );
  await stage('island-shell-append', () => window.toolScrollIsland.appendShell());
  const appended = await readScroll();
  assert.ok(
    appended.total > initial.total && appended.total - appended.height - appended.top <= 1,
    'Shell appended output did not follow actual viewport',
  );
  await output.focus();
  await page.keyboard.press('PageUp');
  await stage('island-shell-middle');
  const middleFade = await inspectFade(output);
  assert.ok(middleFade.top > 0 && middleFade.bottom > 0, 'Shell middle fade differs');
  await output.focus();
  await page.keyboard.press('Home');
  assert.equal(await shell.getByRole('button', { name: '回到最新输出', exact: true }).count(), 0);
  await page.waitForFunction(
    () => (document.querySelector<HTMLElement>('.shell-output-viewport')?.scrollTop ?? 1) <= 1,
  );
  const paused = await readScroll();
  const pausedFade = await inspectFade(output);
  assert.deepEqual(
    await commandHeader.boundingBox(),
    headerBeforeScroll,
    'Shell output scrolling displaced the fixed command header',
  );
  assert.ok(pausedFade.top === 0 && pausedFade.bottom > 0, 'Shell manual top fade differs');
  await stage('island-shell-paused-append', () => window.toolScrollIsland.appendShell());
  assert.equal(
    (await readScroll()).top,
    paused.top,
    'Shell append displaced manual reading position',
  );
  await output.focus();
  await page.keyboard.press('End');
  await stage('island-shell-latest');
  await stage('island-shell-resumed-append', () => window.toolScrollIsland.appendShell());
  const latest = await readScroll();
  const latestFade = await inspectFade(output);
  assert.deepEqual(
    await commandHeader.boundingBox(),
    headerBeforeScroll,
    'Shell return to latest displaced the fixed command header',
  );
  assert.ok(
    latest.total - latest.height - latest.top <= 1,
    'Shell latest action did not scroll viewport',
  );
  assert.ok(latestFade.top > 0 && latestFade.bottom === 0, 'Shell latest fade state differs');
  assert.equal(
    await output.locator('pre').getAttribute('tabindex'),
    '-1',
    'inner Shell pre remained a separate keyboard scroll stop',
  );
  const expectedShell = await page.evaluate(() => window.toolScrollIsland.shellText());
  assert.equal(
    await output.locator('.shell-console-output').textContent(),
    expectedShell,
    'Shell output lost bytes',
  );
  const expectedCommand = await page.evaluate(() => window.toolScrollIsland.commandText());
  assert.equal(
    await shell.locator('.shell-command-text').textContent(),
    expectedCommand,
    'multiline Shell command changed',
  );
  assert.equal(
    await commandHeader.locator('.shell-command-text').textContent(),
    expectedCommand,
    'fixed Shell header lost the original command',
  );
  const copyCommand = commandHeader.getByRole('button', { name: '复制代码', exact: true });
  assert.equal(await copyCommand.count(), 1, 'full Shell command has no copy action');
  await copyCommand.isEnabled().then((enabled) => assert.ok(enabled));
  await stage('island-standalone-success', () =>
    window.toolScrollIsland.shellScenario('execute-success'),
  );
  await page.evaluate(() => window.toolScrollIsland.shellScenario('execute-running'));
  const diffItem = page
    .locator('.conversation .tool-activity')
    .filter({ has: page.getByText('fixture-diff.ts', { exact: true }) })
    .first();
  await diffItem.getByRole('button', { name: '展开 fixture-diff.ts 的差异', exact: true }).click();
  const diff = diffItem.getByRole('region', { name: '文件差异', exact: true });
  await diff.waitFor();
  const expectedDiff = await page.evaluate(() => window.toolScrollIsland.diffText());
  assert.equal(
    await diff.locator('pre').textContent(),
    `${expectedDiff}\n`,
    'diff full content changed',
  );
  const diffInitial = await diff.evaluate((node) => ({
    width: node.clientWidth,
    wide: node.scrollWidth,
    height: node.clientHeight,
    total: node.scrollHeight,
    slot: node.getAttribute('data-slot'),
  }));
  assert.equal(diffInitial.slot, 'scroll-area-viewport');
  assert.ok(
    diffInitial.wide > diffInitial.width && diffInitial.total > diffInitial.height,
    'diff did not expose both scroll axes',
  );
  await diff.hover({ position: { x: 30, y: 20 } });
  await page.mouse.wheel(180, 110);
  await page.waitForTimeout(150);
  const diffWheel = await diff.evaluate((node) => ({
    left: node.scrollLeft,
    top: node.scrollTop,
  }));
  assert.ok(diffWheel.left > 0 && diffWheel.top > 0, 'diff wheel did not move both axes');
  await diffItem.locator('.tool-diff-scroll').hover();
  const horizontalThumb = diffItem.locator(
    '.tool-diff-scroll > [data-slot="scroll-area-scrollbar"][data-orientation="horizontal"] [data-slot="scroll-area-thumb"]',
  );
  await horizontalThumb.waitFor({ state: 'visible' });
  const thumb = await horizontalThumb.boundingBox();
  assert.ok(thumb);
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
  await page.mouse.down();
  await page.mouse.move(thumb.x + thumb.width / 2 + 60, thumb.y + thumb.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  const diffDragged = await diff.evaluate((node) => node.scrollLeft);
  assert.ok(diffDragged > diffWheel.left, 'diff horizontal thumb did not scroll viewport');
  await diff.focus();
  await page.keyboard.press('End');
  await stage('island-diff-end');
  const diffEnd = await diff.evaluate((node) => ({
    top: node.scrollTop,
    height: node.clientHeight,
    total: node.scrollHeight,
  }));
  assert.ok(
    diffEnd.total - diffEnd.height - diffEnd.top <= 1,
    'diff keyboard End did not reach full tail',
  );
  const diffEndFade = await inspectFade(diff);
  assert.ok(diffEndFade.top > 0 && diffEndFade.bottom === 0, 'diff end fade differs');
  await stage('island-grouped', () => window.toolScrollIsland.groupTools());
  const aggregate = page.locator('.conversation .tool-activity-aggregate').first();
  await aggregate.locator(':scope > .tool-activity-summary').click();
  await stage('island-icon-aggregate-open');
  await defaultIcon(
    'aggregate disclosure',
    aggregate.locator(':scope > .tool-activity-summary .tool-activity-chevron'),
    aggregate.locator(':scope > .tool-activity-summary'),
    { height: 32 },
  );
  await defaultIcon(
    'aggregate marker',
    aggregate.locator(':scope > .tool-activity-summary .tool-activity-kind-icon'),
    aggregate.locator(':scope > .tool-activity-summary'),
    { height: 32 },
  );
  const nestedShell = aggregate.locator('.shell-activity').first();
  await nestedShell.locator(':scope > .tool-activity-summary').click();
  const nestedOutput = nestedShell.getByRole('region', { name: 'Shell 执行输出', exact: true });
  await stage('island-group-shell-open');
  const groupViewport = aggregate.locator('.tool-activity-viewport').first();
  await groupViewport.focus();
  await page.keyboard.press('Home');
  await stage('island-group-fade-top');
  const groupTopFade = await inspectFade(groupViewport);
  assert.ok(groupTopFade.top === 0 && groupTopFade.bottom > 0, 'aggregate top fade differs');
  await groupViewport.evaluate((node) => {
    node.scrollTop = (node.scrollHeight - node.clientHeight) / 2;
  });
  await stage('island-group-fade-middle');
  const groupMiddleFade = await inspectFade(groupViewport);
  assert.ok(groupMiddleFade.top > 0 && groupMiddleFade.bottom > 0, 'aggregate middle fade differs');
  await aggregate.locator('.tool-activity-viewport').first().focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() => {
    const node = document.querySelector('.tool-activity-viewport');
    return !!node && node.scrollHeight - node.clientHeight - node.scrollTop <= 1;
  });
  await stage('island-group-fade-end');
  const groupEndFade = await inspectFade(groupViewport);
  assert.ok(groupEndFade.top > 0 && groupEndFade.bottom === 0, 'aggregate end fade differs');
  await nestedOutput.focus();
  await page.keyboard.press('End');
  await stage('island-group-shell-inner-end');
  await aggregate.locator('.tool-activity-viewport').first().focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() => {
    const node = document.querySelector('.tool-activity-viewport');
    return !!node && node.scrollHeight - node.clientHeight - node.scrollTop <= 1;
  });
  await stage('island-group-shell-tail');
  const nestedGeometry = await nestedOutput.evaluate((node) => {
    const inner = node.getBoundingClientRect(),
      outer = node.closest('.tool-activity-viewport')!.getBoundingClientRect();
    const pre = node.querySelector('pre')!;
    const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode()!,
      next = walker.nextNode();
    while (next) {
      if (next.textContent?.trim()) text = next;
      next = walker.nextNode();
    }
    const length = text.textContent?.length ?? 0;
    const range = document.createRange();
    range.setStart(text, Math.max(0, length - 20));
    range.setEnd(text, length);
    const tail = range.getBoundingClientRect();
    return {
      height: inner.height,
      outerHeight: outer.height,
      tailTop: tail.top,
      tailBottom: tail.bottom,
      visibleTop: Math.max(inner.top, outer.top),
      visibleBottom: Math.min(inner.bottom, outer.bottom),
      aggregateHeight: node.closest('.tool-activity-aggregate')!.getBoundingClientRect().height,
    };
  });
  assert.ok(nestedGeometry.aggregateHeight <= 400.5, 'nested Shell exceeded aggregate cap');
  assert.ok(
    nestedGeometry.tailTop >= nestedGeometry.visibleTop - 1 &&
      nestedGeometry.tailBottom <= nestedGeometry.visibleBottom + 1,
    `nested Shell tail clipped ${JSON.stringify(nestedGeometry)}`,
  );
  await nestedShell.locator(':scope > .tool-activity-summary').click();
  const nestedDiffItem = aggregate
    .locator('.tool-activity')
    .filter({ has: page.getByText('fixture-diff.ts', { exact: true }) })
    .first();
  await nestedDiffItem
    .getByRole('button', { name: '展开 fixture-diff.ts 的差异', exact: true })
    .click();
  const nestedDiff = nestedDiffItem.getByRole('region', { name: '文件差异', exact: true });
  await nestedDiff.focus();
  await page.keyboard.press('End');
  await stage('island-group-diff-tail');
  const nestedDiffGeometry = await nestedDiff.evaluate((node) => {
    const box = node.getBoundingClientRect(),
      outer = node.closest('.tool-activity-viewport')!.getBoundingClientRect();
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text && !text.textContent?.includes('DIFF_FULL_END')) text = walker.nextNode();
    if (!text) throw Error('fixture_nested_diff_tail_missing');
    const start = text.textContent!.indexOf('DIFF_FULL_END'),
      range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + 'DIFF_FULL_END'.length);
    const tail = range.getBoundingClientRect();
    return {
      height: box.height,
      tailTop: tail.top,
      tailBottom: tail.bottom,
      visibleTop: Math.max(box.top, outer.top),
      visibleBottom: Math.min(box.bottom, outer.bottom),
      aggregateHeight: node.closest('.tool-activity-aggregate')!.getBoundingClientRect().height,
    };
  });
  assert.ok(
    nestedDiffGeometry.aggregateHeight <= 400.5 &&
      nestedDiffGeometry.tailTop >= nestedDiffGeometry.visibleTop - 1 &&
      nestedDiffGeometry.tailBottom <= nestedDiffGeometry.visibleBottom + 1,
    `nested diff tail clipped ${JSON.stringify(nestedDiffGeometry)}`,
  );
  const shellMatrix = [];
  await nestedDiffItem
    .getByRole('button', { name: '收起 fixture-diff.ts 的差异', exact: true })
    .click();
  const cases = [
    { scenario: 'execute-running', title: '运行命令', footer: /执行中/, success: false },
    { scenario: 'execute-success', title: '已运行', footer: /^成功$/, success: true },
    {
      scenario: 'execute-failed',
      title: '命令执行失败',
      footer: /^已执行 · 非零退出 · 退出码 7$/,
      success: false,
    },
    { scenario: 'execute-unknown', title: '运行命令', footer: /结果未知/, success: false },
    { scenario: 'execute-rejected', title: '运行命令', footer: null, success: false },
    { scenario: 'launch-accepted', title: '已请求运行', footer: /已受理/, success: false },
    { scenario: 'launch-running', title: '已请求运行', footer: /执行中/, success: false },
    { scenario: 'read-running', title: '已读取输出', footer: /执行中/, success: false },
    {
      scenario: 'wait-timeout',
      title: '等待命令',
      footer: /等待超时.*命令仍在运行/,
      success: false,
    },
    {
      scenario: 'stop-requested',
      title: '已请求停止',
      footer: /已请求停止.*等待结束/,
      success: false,
    },
    { scenario: 'legacy-success', title: '已运行', footer: /^成功$/, success: true },
  ] as const;
  const matrixShell = aggregate.locator('.shell-activity').first();
  await matrixShell.locator(':scope > .tool-activity-summary').click();
  for (const entry of cases) {
    await page.evaluate((scenario) => {
      window.liveAggregationPhase = `island-state-${scenario}`;
      window.toolScrollIsland.shellScenario(scenario);
    }, entry.scenario);
    await page.waitForTimeout(80);
    const title = await matrixShell
      .locator(':scope > .tool-activity-summary .tool-activity-title')
      .textContent();
    assert.equal(title, entry.title, `Shell ${entry.scenario} title differs`);
    const result = matrixShell.locator('.shell-result');
    const footer = (await result.count()) ? ((await result.textContent()) ?? '') : '';
    if (entry.footer) assert.match(footer, entry.footer, `Shell ${entry.scenario} result differs`);
    else assert.equal(footer, '', `Shell ${entry.scenario} invented an execution result`);
    assert.equal(
      await matrixShell.locator('.shell-result-icon').count(),
      entry.success ? 1 : 0,
      `Shell ${entry.scenario} used an unqualified success check`,
    );
    await aggregate.locator('.tool-activity-viewport').first().focus();
    await page.keyboard.press('End');
    await page.waitForFunction(() => {
      const node = document.querySelector('.tool-activity-viewport');
      return !!node && node.scrollHeight - node.clientHeight - node.scrollTop <= 1;
    });
    const geometry = await matrixShell.evaluate((node) => {
      const card = node.querySelector('.shell-output')!.getBoundingClientRect();
      const result = node.querySelector('.shell-result');
      const box = result?.getBoundingClientRect();
      const clip = node.closest('.tool-activity-viewport')?.getBoundingClientRect();
      return {
        card: [card.x, card.y, card.width, card.height],
        footer: box ? [box.x, box.y, box.width, box.height] : null,
        fontSize: result ? getComputedStyle(result).fontSize : null,
        clip: clip ? [clip.x, clip.y, clip.width, clip.height] : null,
      };
    });
    if (geometry.footer) {
      const [x, y, w, h] = geometry.footer,
        [cx, cy, cw, ch] = geometry.card;
      assert.ok(
        x! >= cx! + cw! / 2 && y! + h! <= cy! + ch! + 1 && x! + w! <= cx! + cw! + 1,
        `Shell ${entry.scenario} status is not at card bottom right`,
      );
      assert.equal(geometry.fontSize, '13px', 'Shell footer auxiliary text differs');
      if (geometry.clip) {
        const [, clipY, , clipHeight] = geometry.clip;
        assert.ok(
          y! >= clipY! - 1 && y! + h! <= clipY! + clipHeight! + 1,
          `Shell ${entry.scenario} footer clipped by aggregate viewport`,
        );
      }
    }
    assert.equal(
      await matrixShell.locator('.shell-command-text').textContent(),
      expectedCommand,
      `Shell ${entry.scenario} lost command bytes`,
    );
    if (entry.scenario === 'execute-rejected') {
      const summary = matrixShell.locator(':scope > .tool-activity-summary');
      const marker = summary.locator('.tool-approval-rejected');
      const reason = 'SHELL_APPROVAL_REJECTION_REASON';
      await summary.scrollIntoViewIfNeeded();
      await summary.click();
      assert.equal(await summary.getAttribute('aria-expanded'), 'false');
      await matrixShell.locator('.shell-output').waitFor({ state: 'hidden' });
      assert.equal(await marker.textContent(), '', 'rejection kept permanent status text');
      assert.equal(await marker.getAttribute('aria-label'), '自动审批未通过');
      assert.equal(await marker.getAttribute('tabindex'), null, 'nested approval tabstop');
      assert.ok(!(await matrixShell.textContent())?.includes(reason), 'collapsed reason leaked');
      const appearance = await marker.evaluate((node) => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--attention-foreground)';
        node.append(probe);
        const warning = getComputedStyle(probe).color;
        probe.remove();
        const icon = node.querySelector('svg')!.getBoundingClientRect();
        return {
          color: getComputedStyle(node).color,
          warning,
          opacity: getComputedStyle(node).opacity,
          width: icon.width,
          height: icon.height,
        };
      });
      assert.equal(appearance.color, appearance.warning, 'rejection is not warning colored');
      assert.equal(appearance.opacity, '1');
      assert.equal(appearance.width, 14);
      assert.equal(appearance.height, 14);
      const before = await summary.boundingBox();
      const tooltip = page.locator('.tool-approval-tooltip:not([data-state="closed"])');
      await marker.hover();
      await tooltip.waitFor({ state: 'visible' });
      assert.ok((await tooltip.textContent())?.includes('自动审批未通过'));
      assert.ok(!(await tooltip.textContent())?.includes(reason), 'reason leaked into tooltip');
      assert.deepEqual(await summary.boundingBox(), before, 'rejection tooltip shifted row');
      await stage('island-rejection-hover');
      await page.mouse.move(5, 5, { steps: 8 });
      await tooltip.waitFor({ state: 'hidden' });
      await summary.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await tooltip.waitFor({ state: 'visible' });
      await stage('island-rejection-keyboard');
      await page.keyboard.press('Escape');
      await tooltip.waitFor({ state: 'hidden' });
      assert.equal(await summary.getAttribute('aria-expanded'), 'false');
      await summary.click();
      assert.equal(await summary.getAttribute('aria-expanded'), 'true');
      assert.equal(
        await matrixShell.locator('.shell-console-output').textContent(),
        reason,
        'expanded rejection did not retain its complete reason',
      );
    }
    await stage(`island-state-${entry.scenario}`);
    shellMatrix.push({ scenario: entry.scenario, title, footer, geometry });
  }
  const samples = await page.evaluate(() => window.liveAggregationSamples);
  await cdp.send('Page.stopScreencast');
  report.cases.push({
    theme,
    width,
    errors,
    screenshotFrames: sample.screenshotFrames,
    samples,
    verification: {
      iconChecks,
      standaloneGeometry,
      headerBeforeScroll,
      headerBorder,
      initial,
      initialFade,
      appended,
      middleFade,
      paused,
      pausedFade,
      latest,
      latestFade,
      diffInitial,
      diffWheel,
      diffDragged,
      diffEnd,
      diffEndFade,
      nestedGeometry,
      groupTopFade,
      groupMiddleFade,
      groupEndFade,
      nestedDiffGeometry,
      shellMatrix,
    },
  });
  await Bun.write(path.join(artifact, 'report.json'), JSON.stringify(report, null, 2));
  assert.deepEqual(errors, [], 'tool island page errors');
  for (const sample of samples) {
    assert.equal(sample.overflow, false, 'tool island overflowed page');
    assert.equal(sample.conversationOverflow, false, 'tool island overflowed conversation');
    assert.equal(sample.nestedButtons, 0, 'tool island nested buttons');
  }
  console.log(
    JSON.stringify({
      toolDetails,
      theme,
      width,
      samples: samples.length,
      screenshotFrames: sample.screenshotFrames,
      nestedGeometry,
      errors,
    }),
  );
  await page.close();
}
