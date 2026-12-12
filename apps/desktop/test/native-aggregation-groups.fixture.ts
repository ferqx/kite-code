import assert from 'node:assert/strict';
import path from 'node:path';
import { artifact, longGroup, report } from './native-aggregation-session.fixture';

export async function verifyGroups(sample: {
  theme: 'light' | 'dark';
  width: number;
  page: import('playwright').Page;
  errors: string[];
  cdp: import('playwright').CDPSession;
  screenshotFrames: number;
  stage: (name: string, perform?: () => void) => Promise<void>;
}) {
  const { theme, width } = sample;
  const { page, errors, cdp, stage } = sample;
  const detail = await page.evaluate(() => {
    window.liveAggregationPhase = 'long-receipts';
    return window.liveAggregationFixture.longGroup();
  });
  await page.waitForFunction(() => window.liveAggregationFixture.pending() > 0);
  for (let attempt = 0; attempt < 6; attempt++) {
    await page.evaluate(() => window.liveAggregationFixture.flush());
    await page.waitForTimeout(35);
  }
  const aggregate = page.locator('.conversation:visible .tool-activity-aggregate').first();
  const summary = aggregate.locator(':scope > .tool-activity-summary');
  await stage('long-collapsed');
  assert.equal(
    (await summary.textContent())?.trim(),
    (await summary.locator('.tool-activity-title').textContent())?.trim(),
    'aggregate title appended summary text',
  );
  assert.ok(
    !(await aggregate.textContent())?.includes('FAILED_WRITE_DETAIL_START'),
    'collapsed group leaked failure reason',
  );
  assert.ok(
    !(await aggregate.textContent())?.includes('APPROVAL_REJECTION_START'),
    'collapsed group leaked approval reason',
  );
  await summary.click();
  const viewport = aggregate.locator(
    '.tool-activity-viewport[role="region"][aria-label="工具执行明细"]',
  );
  const steps = viewport.locator('.tool-activity-steps');
  await viewport.waitFor();
  await stage('long-expanded');
  assert.equal(await steps.locator(':scope > *').count(), 36, 'long group omitted tools');
  assert.ok(
    !(await steps.textContent())?.includes('FAILED_WRITE_DETAIL_START'),
    'expanded aggregate leaked unopened failure reason',
  );
  assert.ok(
    !(await steps.textContent())?.includes('APPROVAL_REJECTION_START'),
    'expanded aggregate leaked unopened approval reason',
  );
  const initial = await aggregate.evaluate((node) => {
    const scroll = node.querySelector<HTMLElement>('.tool-activity-viewport')!;
    const list = node.querySelector<HTMLElement>('.tool-activity-steps')!;
    const header = node.querySelector('.tool-activity-summary')!.getBoundingClientRect();
    return {
      height: node.getBoundingClientRect().height,
      clientHeight: scroll.clientHeight,
      scrollHeight: scroll.scrollHeight,
      rowGap: getComputedStyle(list).rowGap,
      tabIndex: scroll.tabIndex,
      header: [header.x, header.y, header.width, header.height],
      viewportTop: node.closest('.conversation-viewport')?.scrollTop,
      footer: [...document.querySelectorAll('.conversation-footer')]
        .find((item) => item.getBoundingClientRect().height > 0)
        ?.getBoundingClientRect()
        .toJSON(),
    };
  });
  assert.ok(
    initial.height <= 400.5 && initial.height >= 399,
    'expanded aggregate did not respect the 400px cap',
  );
  assert.ok(
    initial.scrollHeight > initial.clientHeight,
    'long details did not overflow internally',
  );
  assert.equal(initial.tabIndex, 0, 'details are not keyboard focusable');
  assert.equal(initial.rowGap, '0px', 'aggregate tool rows did not respect the zero gap');
  const fadeState = (scroll: typeof viewport) =>
    scroll.evaluate((node) => {
      const style = getComputedStyle(node);
      const usedLength = (value: string) => {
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
        scrollTop: node.scrollTop,
        clientHeight: node.clientHeight,
        scrollHeight: node.scrollHeight,
        top: usedLength(style.getPropertyValue('--scroll-fade-t')),
        bottom: usedLength(style.getPropertyValue('--scroll-fade-b')),
        topRaw: style.getPropertyValue('--scroll-fade-t'),
        bottomRaw: style.getPropertyValue('--scroll-fade-b'),
        mask: style.maskImage,
        timeline: style.getPropertyValue('animation-timeline'),
        slot: node.getAttribute('data-slot'),
        nativeScrollTimeline: CSS.supports('animation-timeline', 'scroll()'),
      };
    });
  const pointerScroll = async (scroll: typeof viewport, root: typeof aggregate, phase: string) => {
    await scroll.focus();
    await page.keyboard.press('Home');
    await page.waitForTimeout(100);
    const top = await fadeState(scroll);
    assert.equal(top.slot, 'scroll-area-viewport', `${phase}: wrong scrolling node`);
    assert.ok(
      top.nativeScrollTimeline && top.mask !== 'none',
      `${phase}: scroll fade did not load`,
    );
    assert.ok(
      top.top === 0 && top.bottom > 0,
      `${phase}: top fade state differs ${JSON.stringify(top)}`,
    );
    await scroll.hover({ position: { x: 40, y: 25 } });
    await page.mouse.wheel(0, 90);
    await page.waitForTimeout(150);
    const wheel = await fadeState(scroll);
    assert.ok(
      wheel.scrollTop > 0 && wheel.top > 0 && wheel.bottom > 0,
      `${phase}: wheel did not scroll/fade actual viewport`,
    );
    await stage(`${phase}-wheel`);
    await scroll.focus();
    await page.keyboard.press('Home');
    await page.waitForTimeout(100);
    await root.hover();
    const thumb = root.locator(
      ':scope > [data-slot="scroll-area-scrollbar"][data-orientation="vertical"] [data-slot="scroll-area-thumb"]',
    );
    await thumb.waitFor({ state: 'visible' });
    const box = await thumb.boundingBox();
    assert.ok(box && box.height > 0, `${phase}: Radix thumb missing`);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 40, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const dragged = await fadeState(scroll);
    assert.ok(
      dragged.scrollTop > 0 && dragged.top > 0,
      `${phase}: thumb did not scroll actual viewport`,
    );
    await stage(`${phase}-thumb`);
    await scroll.focus();
    await page.keyboard.press('Home');
    await page.waitForTimeout(100);
    return { top, wheel, dragged };
  };
  const aggregatePointer = await pointerScroll(
    viewport,
    aggregate.locator('.tool-activity-scroll').first(),
    'long-aggregate',
  );
  await viewport.focus();
  await page.keyboard.press('PageDown');
  await page.waitForFunction(
    () =>
      (document.querySelector<HTMLElement>('.conversation .tool-activity-viewport')?.scrollTop ??
        0) > 0,
  );
  const pageDownTop = await viewport.evaluate((node) => node.scrollTop);
  await page.keyboard.press('End');
  await page.waitForTimeout(180);
  const endTop = await viewport.evaluate((node) => node.scrollTop);
  assert.ok(endTop > pageDownTop, 'End did not reach later tool rows');
  await stage('long-keyboard-end');
  const aggregateEndFade = await fadeState(viewport);
  assert.ok(
    aggregateEndFade.top > 0 && aggregateEndFade.bottom === 0,
    'aggregate end fade state differs',
  );
  const failed = steps
    .locator('.tool-activity')
    .filter({ has: page.getByText('fixture-target-execution-2', { exact: true }) })
    .first();
  const denied = steps
    .locator('.tool-activity')
    .filter({ has: page.getByText('fixture-target-execution-4', { exact: true }) })
    .first();
  const readReasonTail = async (item: typeof failed, marker: string, phase: string) => {
    const detail = item.getByRole('region', { name: '工具异常详情', exact: true });
    assert.ok(
      await detail.evaluate(
        (node) =>
          node.classList.contains('tool-detail-viewport') &&
          node.classList.contains('scroll-fade-y'),
      ),
    );
    const pointer = await pointerScroll(detail, item.locator('.tool-detail-scroll').first(), phase);
    await detail.focus();
    await page.keyboard.press('End');
    await page.waitForTimeout(180);
    const geometry = await detail.evaluate((node, endMarker) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let text: Node | null = walker.nextNode();
      while (text && !text.textContent?.includes(endMarker)) text = walker.nextNode();
      if (!text) throw Error('fixture_detail_tail_missing');
      const start = text.textContent!.indexOf(endMarker);
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + endMarker.length);
      const tail = range.getBoundingClientRect(),
        box = node.getBoundingClientRect();
      const outer = node.closest('.tool-activity-viewport')!.getBoundingClientRect();
      return {
        scrollTop: node.scrollTop,
        clientHeight: node.clientHeight,
        scrollHeight: node.scrollHeight,
        tailTop: tail.top,
        tailBottom: tail.bottom,
        visibleTop: Math.max(box.top, outer.top),
        visibleBottom: Math.min(box.bottom, outer.bottom),
        tabIndex: (node as HTMLElement).tabIndex,
      };
    }, marker);
    assert.equal(geometry.tabIndex, 0, 'error detail cannot receive keyboard focus');
    assert.ok(
      geometry.scrollTop > 0 &&
        geometry.scrollTop >= geometry.scrollHeight - geometry.clientHeight - 1,
      'End did not scroll complete error reason',
    );
    assert.ok(
      geometry.tailTop >= geometry.visibleTop - 1 &&
        geometry.tailBottom <= geometry.visibleBottom + 1,
      'long error tail is outside readable scroll area',
    );
    await stage(phase);
    const endFade = await fadeState(detail);
    assert.ok(endFade.top > 0 && endFade.bottom === 0, `${phase}: end fade state differs`);
    return { ...geometry, pointer, endFade };
  };
  await failed.locator(':scope > .tool-activity-summary').click();
  await stage('long-failed-item-open');
  assert.ok(
    (await failed.textContent())?.includes(detail.error),
    'failed item did not reveal its complete original reason',
  );
  assert.ok(
    !(await steps.textContent())?.includes('APPROVAL_REJECTION_START'),
    'opening failed item revealed another item reason',
  );
  const failureTail = await readReasonTail(failed, 'FAILED_WRITE_DETAIL_END', 'long-failed-tail');
  await summary.click();
  await stage('long-recollapsed');
  assert.ok(
    !(await aggregate.textContent())?.includes('FAILED_WRITE_DETAIL_START'),
    'closed group retained visible failure reason',
  );
  await summary.click();
  await stage('long-reopened');
  assert.equal(
    await failed.locator(':scope > .tool-activity-summary').getAttribute('aria-expanded'),
    'true',
    'group reopen lost item disclosure choice',
  );
  assert.ok(
    (await failed.textContent())?.includes(detail.error),
    'group reopen lost complete failure reason',
  );
  await failed.locator(':scope > .tool-activity-summary').click();
  await denied.locator(':scope > .tool-activity-summary').click();
  await stage('long-approval-item-open');
  assert.ok(
    (await denied.textContent())?.includes(detail.approval),
    'approval item did not reveal its complete original reason',
  );
  assert.ok(
    !(await steps.textContent())?.includes('FAILED_WRITE_DETAIL_START'),
    'closing failed item did not hide its reason',
  );
  const approvalTail = await readReasonTail(denied, 'APPROVAL_REJECTION_END', 'long-approval-tail');
  assert.ok(
    await aggregate.evaluate((node) => node.getBoundingClientRect().height <= 400.5),
    'long error details exceeded aggregate cap',
  );
  await viewport.focus();
  await page.keyboard.press('End');
  await stage('long-approval-keyboard-end');
  await denied.locator(':scope > .tool-activity-summary').click();
  await page.waitForTimeout(280);
  const colors = await aggregate.evaluate((node) => {
    const resolve = (variable: string) => {
      const probe = document.createElement('span');
      probe.style.cssText = `position:absolute;visibility:hidden;color:var(${variable})`;
      node.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    return { muted: resolve('--muted-foreground'), destructive: resolve('--destructive') };
  });
  const approvalMatrix = [];
  for (const entry of detail.matrix) {
    const item = steps
      .locator('.tool-activity')
      .filter({ has: page.getByText(`${entry.definitionId} · 1`, { exact: true }) })
      .first();
    const itemSummary = item.locator(':scope > .tool-activity-summary');
    await itemSummary.scrollIntoViewIfNeeded();
    await page.mouse.move(1, 1);
    const inspect = () =>
      itemSummary.evaluate((node) =>
        [...node.querySelectorAll('.tool-approval,.tool-step-status,.tool-activity-state')].map(
          (label) => ({
            text: label.getAttribute('aria-label') ?? label.textContent ?? '',
            visibleText: label.textContent ?? '',
            approval: label.classList.contains('tool-approval'),
            fontSize: getComputedStyle(label).fontSize,
            color: getComputedStyle(label).color,
          }),
        ),
      );
    const normal = await inspect();
    const rowError = (await itemSummary.getAttribute('data-status')) === 'error';
    assert.ok(
      !(await item.textContent())?.includes('MATRIX_APPROVAL_SUCCESS_REASON_MUST_STAY_HIDDEN'),
      `${entry.definitionId}: approved explanation visible in closed item`,
    );
    const approvalLabels = normal.filter((label) => label.approval);
    assert.deepEqual(
      approvalLabels.map((label) => label.text),
      [entry.approval],
      `${entry.definitionId}: approval status differs`,
    );
    assert.equal(normal.length, 1, `${entry.definitionId}: tool heading includes a status suffix`);
    assert.equal(normal[0]?.visibleText, '', `${entry.definitionId}: approval is visible as text`);
    if (entry.status) assert.ok((await item.getAttribute('aria-label'))?.includes(entry.status));
    for (const label of normal) {
      assert.equal(label.fontSize, '13px', `${entry.definitionId}: status font differs`);
      assert.equal(
        label.color,
        entry.approval === '自动审批未通过'
          ? await itemSummary.evaluate((node) => {
              const probe = document.createElement('span');
              probe.style.color = 'var(--attention-foreground)';
              node.append(probe);
              const color = getComputedStyle(probe).color;
              probe.remove();
              return color;
            })
          : rowError
            ? colors.destructive
            : colors.muted,
        `${entry.definitionId}: status color differs`,
      );
    }
    if (entry.reason)
      assert.ok(
        !(await item.textContent())?.includes(entry.reason),
        `${entry.definitionId}: reason visible before item disclosure`,
      );
    await stage(`matrix-${entry.definitionId.replaceAll('.', '-')}-closed`);
    await itemSummary.hover();
    assert.deepEqual(
      await inspect(),
      normal,
      `${entry.definitionId}: hovering changed status style`,
    );
    await stage(`matrix-${entry.definitionId.replaceAll('.', '-')}-hover`);
    let expanded: typeof normal | undefined;
    if ((await itemSummary.getAttribute('aria-expanded')) !== null) {
      await itemSummary.click();
      expanded = await inspect();
      assert.deepEqual(expanded, normal, `${entry.definitionId}: expanded status brightened`);
      if (entry.reason)
        assert.ok(
          (await item.textContent())?.includes(entry.reason),
          `${entry.definitionId}: original reason missing after disclosure`,
        );
      assert.ok(
        !(await item.textContent())?.includes('MATRIX_APPROVAL_SUCCESS_REASON_MUST_STAY_HIDDEN'),
        `${entry.definitionId}: approved explanation visible in expanded item`,
      );
      await stage(`matrix-${entry.definitionId.replaceAll('.', '-')}`);
      await itemSummary.click();
      await page.waitForTimeout(280);
      if (entry.reason)
        assert.ok(
          !(await item.textContent())?.includes(entry.reason),
          `${entry.definitionId}: closing retained visible reason`,
        );
    } else await stage(`matrix-${entry.definitionId.replaceAll('.', '-')}`);
    approvalMatrix.push({
      definitionId: entry.definitionId,
      normal,
      hovered: await inspect(),
      expanded,
    });
  }
  const webRows = steps
    .locator('.tool-activity')
    .filter({ has: page.getByText('读取网页', { exact: true }) });
  assert.equal(await webRows.count(), 6, 'Web rows lost their known presentation');
  assert.notEqual(
    await summary.getAttribute('data-status'),
    'error',
    'a failed child colored the aggregate as a failure',
  );
  const webVisual = [];
  for (let index = 0; index < 6; index++) {
    const item = webRows.nth(index),
      header = item.locator(':scope > .tool-activity-summary');
    await header.scrollIntoViewIfNeeded();
    await page.mouse.move(1, 1);
    const inspect = () =>
      header.evaluate((node) => ({
        text: node.textContent,
        error: node.getAttribute('data-status') === 'error',
        color: getComputedStyle(node).color,
        parts: [
          ...node.querySelectorAll(
            '.tool-label,.tool-step-target,.tool-approval,.tool-activity-chevron',
          ),
        ].map((part) => getComputedStyle(part).color),
        status: [...node.querySelectorAll('.tool-activity-state')].map((part) => ({
          hidden: part.classList.contains('sr-only'),
          width: part.getBoundingClientRect().width,
          text: part.textContent,
        })),
      }));
    const normal = await inspect();
    assert.ok(normal.text?.includes('github.com/'), 'Web row omitted its site/path');
    assert.ok(
      !normal.text?.includes('web_fetch') &&
        !normal.text?.includes('WEB_QUERY') &&
        !normal.text?.includes('WEB_FRAGMENT'),
      'Web row leaked internal title or URL secrets',
    );
    if (index === 5) {
      assert.equal(normal.error, true);
      assert.equal(normal.color, colors.destructive);
      assert.ok(
        normal.parts.every((color) => color === colors.destructive),
        'failed Web row did not color its entire heading',
      );
      assert.ok(
        normal.status.every((status) => status.hidden && status.width <= 1),
        'failed Web row retained a visible status suffix',
      );
      await stage('web-failed-closed');
      await header.hover();
      assert.equal((await inspect()).color, colors.destructive, 'hover erased Web failure color');
      await stage('web-failed-hover');
      await header.click();
      assert.ok((await item.textContent())?.includes('网页读取超时'));
      assert.ok((await item.textContent())?.includes('web_timeout'));
      assert.ok(!(await item.textContent())?.includes('WEB_APPROVAL_REASON_MUST_STAY_HIDDEN'));
      assert.equal((await inspect()).color, colors.destructive, 'open erased Web failure color');
      await stage('web-failed-open');
      await viewport.focus();
      await page.keyboard.press('End');
      await page.waitForTimeout(120);
      const reason = item.getByRole('region', { name: '工具异常详情', exact: true });
      const geometry = await reason.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        const clip = node.closest('.tool-activity-viewport')!.getBoundingClientRect();
        return {
          top: bounds.top,
          bottom: bounds.bottom,
          clipTop: clip.top,
          clipBottom: clip.bottom,
        };
      });
      assert.ok(
        geometry.top >= geometry.clipTop - 0.5 && geometry.bottom <= geometry.clipBottom + 0.5,
        `Web timeout explanation is not readable after scrolling: ${JSON.stringify(geometry)}`,
      );
      await stage('web-failed-reason-visible');
      await header.click();
      await stage('web-failed-reclosed');
    } else {
      assert.equal(normal.error, false, 'successful Web request was colored as a failure');
      assert.equal(
        await header.getAttribute('aria-expanded'),
        null,
        'successful Web request still opens page content',
      );
      assert.equal(
        await item.locator('.tool-activity-content').count(),
        0,
        'successful Web request retained page body',
      );
    }
    webVisual.push(normal);
  }
  const final = await aggregate.evaluate((node) => {
    const header = node.querySelector('.tool-activity-summary')!.getBoundingClientRect();
    return {
      header: [header.x, header.y, header.width, header.height],
      viewportTop: node.closest('.conversation-viewport')?.scrollTop,
      footer: [...document.querySelectorAll('.conversation-footer')]
        .find((item) => item.getBoundingClientRect().height > 0)
        ?.getBoundingClientRect()
        .toJSON(),
    };
  });
  assert.deepEqual(
    final,
    { header: initial.header, viewportTop: initial.viewportTop, footer: initial.footer },
    'internal scrolling moved aggregate title, outer reading or input',
  );
  // Wheel chaining must work in both directions after the inner reader reaches
  // its limit. A shorter window makes the actual conversation overflow too.
  await page.setViewportSize({ width, height: 620 });
  const conversation = page.locator('.conversation:visible .conversation-viewport');
  const wheelBoundary = async (direction: 'up' | 'down') => {
    await viewport.evaluate((node, direction) => {
      const outer = node.closest<HTMLElement>('.conversation-viewport')!;
      outer.scrollTop = direction === 'up' ? 50 : 0;
      node.scrollTop = direction === 'up' ? 0 : node.scrollHeight;
    }, direction);
    await page.waitForTimeout(150);
    const point = await viewport.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const outer = node.closest<HTMLElement>('.conversation-viewport')!;
      const clip = outer.getBoundingClientRect();
      return {
        x: box.x + 40,
        y: Math.max(box.top, clip.top) + 25,
        before: outer.scrollTop,
        inner: node.scrollTop,
        max: node.scrollHeight - node.clientHeight,
        overscroll: getComputedStyle(node).overscrollBehaviorY,
      };
    });
    const before = point.before;
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, direction === 'up' ? -180 : 180);
    await page.waitForTimeout(200);
    const after = await conversation.evaluate((node) => node.scrollTop);
    assert.ok(
      direction === 'up' ? after < before : after > before,
      `aggregate ${direction} boundary trapped the conversation wheel (${JSON.stringify(point)} -> ${after})`,
    );
    await stage(`long-wheel-chain-${direction}`);
    return { before, after };
  };
  const wheelChaining = { up: await wheelBoundary('up'), down: await wheelBoundary('down') };
  const samples = await page.evaluate(() => window.liveAggregationSamples);
  await cdp.send('Page.stopScreencast');
  report.cases.push({
    theme,
    width,
    errors,
    screenshotFrames: sample.screenshotFrames,
    samples,
    verification: {
      initial,
      final,
      pageDownTop,
      endTop,
      aggregatePointer,
      wheelChaining,
      aggregateEndFade,
      failureTail,
      approvalTail,
      colors,
      approvalMatrix,
      webVisual,
    },
  });
  await Bun.write(path.join(artifact, 'report.json'), JSON.stringify(report, null, 2));
  assert.deepEqual(errors, [], 'long group page errors');
  for (const sample of samples.filter((item) => item.activities.length > 0)) {
    assert.equal(sample.summaryExtras, 0, 'aggregate header retained summary statistics/status');
    assert.equal(sample.nestedButtons, 0, 'nested tool buttons');
    assert.equal(sample.overflow, false, 'long group caused horizontal overflow');
  }
  console.log(
    JSON.stringify({
      longGroup,
      theme,
      width,
      samples: samples.length,
      screenshotFrames: sample.screenshotFrames,
      initial,
      pageDownTop,
      endTop,
      errors,
    }),
  );
  await page.close();
}
