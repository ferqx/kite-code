import assert from 'node:assert/strict';
import path from 'node:path';
import type { Locator } from 'playwright';
import { artifact, report, server } from './native-aggregation-session.fixture';

async function clickToolRow(row: Locator) {
  const mouse = row.page().mouse;
  const check = async (phase: string) => {
    const painted = await row.evaluate(async (target) => {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const parts = [
        target,
        target.closest('[data-trace-line]'),
        ...target.querySelectorAll('[data-trace-line]'),
      ];
      return parts.flatMap((node) => {
        if (!node) return [];
        const { backgroundColor, borderWidth, outlineStyle } = getComputedStyle(node);
        if (
          backgroundColor === 'rgba(0, 0, 0, 0)' &&
          borderWidth === '0px' &&
          outlineStyle === 'none'
        )
          return [];
        return [{ title: node.textContent, backgroundColor, borderWidth, outlineStyle }];
      });
    });
    assert.deepEqual(painted, [], `${row} ${phase} ${JSON.stringify(painted)}`);
  };
  await row.hover({ position: { x: 8, y: 8 } });
  await check('hover');
  await mouse.down({ button: 'right' });
  await mouse.up({ button: 'right' });
  await check('context menu');
  await mouse.down();
  await check('pressed');
  await mouse.up();
  await check('click');
  await mouse.move(0, 0);
  await check('leave');
}

async function verifyChildIcons(page: import('playwright').Page, label: string) {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(`${server.url}?island=child-icons`);
  const group = page.locator('.child-agent-creation-group');
  const button = group.locator(':scope > button');
  const strip = button.locator('.child-agent-creation-icons');
  const avatars = strip.locator('[data-child-icon]');
  await strip.getByText('+2', { exact: true }).waitFor();
  assert.equal(await avatars.count(), 5);
  assert.ok((await button.getAttribute('aria-label'))?.includes('文件审阅'));
  await button.focus();
  await button.press('Enter');
  const details = group.locator('.child-agent-creation-link');
  await details.last().waitFor();
  assert.equal(await details.count(), 7);
  const clocks = await group.evaluate((element) =>
    Array.from(
      element.querySelectorAll('[data-agent-glyph="panda"],[data-agent-glyph="cat"]'),
      (svg) => svg.getAnimations({ subtree: true }).map((a) => a.startTime),
    ),
  );
  assert.equal(clocks.length, 4);
  assert.deepEqual(clocks.slice(0, 2), clocks.slice(2));
  assert.notEqual(clocks[0]?.[0], clocks[1]?.[0]);
  await group.screenshot({ path: path.join(artifact, `${label}-child-icons.png`) });
  const container = page.locator('.agent-turn-body');
  for (const [width, visible] of [
    [380, 7],
    [240, 3],
    [320, 5],
  ] as const) {
    await container.evaluate((el, px) => {
      el.style.width = px + 'px';
    }, width);
    await page.waitForFunction(
      (n) =>
        document.querySelectorAll('.child-agent-creation-icons [data-child-icon]').length === n,
      visible,
    );
    assert.equal(await strip.textContent(), visible === 7 ? '' : '+' + (7 - visible));
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
    assert.ok(await button.evaluate((el) => el === document.activeElement));
    assert.ok(
      await strip.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return (
          [...el.children].every((node) => node.getBoundingClientRect().right <= rect.right) &&
          el.nextElementSibling!.getBoundingClientRect().left - rect.right === 6
        );
      }),
    );
  }
  await button.press('Enter');
  await details.first().waitFor({ state: 'hidden' });
}

export async function verifyMotion(sample: {
  theme: 'light' | 'dark';
  width: number;
  page: import('playwright').Page;
  errors: string[];
  label: string;
  cdp: import('playwright').CDPSession;
  screenshotFrames: number;
  stage: (name: string, perform?: () => void) => Promise<void>;
}) {
  const { theme, width } = sample;
  const { page, errors, label, cdp, stage } = sample;
  await page.setViewportSize({ width, height: 560 });
  const dismissSummary = async () => {
    const toggle = page.locator('.environment-information-toggle[aria-expanded="true"]');
    if (await toggle.isVisible()) await toggle.click();
  };
  await dismissSummary();
  await page.evaluate(() => {
    window.liveAggregationFixture.add(1, true);
    window.liveAggregationFixture.startNativeShell('execute-live');
    window.liveAggregationFixture.phaseNativeShell('execute-live', 'running');
    for (const index of [2, 4, 7, 8, 9, 11, 14]) window.liveAggregationFixture.add(index, true);
  });
  const trigger = page.locator('.conversation-trace > button').first();
  await trigger.waitFor();
  const sparkles = trigger.locator('svg.conversation-trace-progress');
  const runningLabel = page.locator('.agent-turn-running > [role="status"]');
  const traceTitle = trigger.locator('[data-slot="trace-title"]');
  const assertNeutral = (color: string) => {
    const channels = color.match(/^(?:rgb\(|color\(srgb )([\d.]+),? ([\d.]+),? ([\d.]+)\)$/u);
    assert.ok(channels, color);
    assert.equal(channels[1], channels[2], color);
    assert.equal(channels[2], channels[3], color);
  };
  const checkNeutralIcon = async (icon: Locator) => {
    const colors = await icon.evaluate((svg) =>
      [svg, ...svg.querySelectorAll('*')].map((node) => getComputedStyle(node).color),
    );
    for (const color of new Set(colors)) assertNeutral(color);
  };
  const checkShimmer = async (target: Locator, spread?: '1.6em' | '3.5em') => {
    const style = await target.evaluate((node) => {
      const css = getComputedStyle(node);
      return {
        name: css.animationName,
        duration: css.animationDuration,
        spread: css.getPropertyValue('--shimmer-spread').trim(),
        peak: css.getPropertyValue('--shimmer-color').trim(),
        gradient: css.backgroundImage,
        stops: css.backgroundImage.match(/(?:rgb\(|color\(srgb )[^)]+\)/gu) ?? [],
        transparent: css.webkitTextFillColor === 'rgba(0, 0, 0, 0)',
      };
    });
    assert.equal(style.name, spread ? 'tw-shimmer' : 'none');
    assert.equal(style.gradient !== 'none', !!spread);
    assert.equal(style.transparent, !!spread);
    if (spread) {
      assert.match(style.gradient, /^linear-gradient\(/u);
      assert.equal(style.duration, '1.35s');
      assert.equal(style.spread, spread);
      assert.equal(style.peak, theme === 'light' ? 'black' : 'white');
      assert.ok(style.stops.length >= 2);
      for (const stop of style.stops) assertNeutral(stop);
    }
  };
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  assert.equal(await trigger.getAttribute('aria-description'), '进行中');
  await checkShimmer(runningLabel);
  await checkShimmer(traceTitle, '3.5em');
  await checkShimmer(page.locator('.agent-turn-running'));
  const movingIcon = trigger.locator('svg[data-tool-glyph][data-moving]');
  const motionCount = () =>
    movingIcon.evaluate(
      (svg) =>
        svg.querySelectorAll('[data-part]').length &&
        Array.from(svg.querySelectorAll('[data-part]')).flatMap((node) => node.getAnimations())
          .length,
    );
  assert.equal(await sparkles.count(), 0);
  assert.equal(await movingIcon.getAttribute('data-tool-glyph'), 'edit');
  await checkNeutralIcon(movingIcon);
  assert.equal(await motionCount(), 2);
  for (const media of [
    { reducedMotion: 'reduce' },
    { reducedMotion: 'no-preference', forcedColors: 'active' },
  ] as const) {
    await page.emulateMedia(media);
    await checkShimmer(traceTitle);
    await checkShimmer(runningLabel);
    await page.waitForFunction(
      () =>
        !document.querySelector('.conversation-trace > button [data-part]')?.getAnimations().length,
    );
    assert.equal(await motionCount(), 0);
  }
  await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
  await page.waitForFunction(
    () =>
      document.querySelector('.conversation-trace > button [data-part]')?.getAnimations().length,
  );
  await trigger.hover();
  await checkShimmer(traceTitle, '3.5em');
  // Observe individual rows, not just the outer trace node and its final rectangle.
  const probe = await page.evaluateHandle(() => {
    const frames: ReturnType<typeof snapshot>[] = [];
    const state = { frames, running: true };
    const identities = new WeakMap<Element, number>();
    let nextId = 0;
    const identity = (node: Element) => {
      if (!identities.has(node)) identities.set(node, ++nextId);
      return identities.get(node);
    };
    function snapshot() {
      const trace = document.querySelector('.conversation-trace');
      const viewport = document.querySelector('.conversation-viewport');
      const panel = trace?.querySelector(':scope > .collapsible-motion-content');
      const summary = trace?.querySelector(':scope > button');
      const marker = summary?.querySelector('[data-slot="trace-icon"]:first-child');
      const title = summary?.querySelector('[data-slot="trace-title"]');
      const shell = trace?.querySelector('.shell-output');
      const output = shell?.querySelector('pre');
      const range = document.createRange();
      if (output) range.selectNodeContents(output);
      return {
        phase: window.liveAggregationPhase,
        title: title?.textContent,
        heading: summary && identity(summary),
        shell: output &&
          shell && {
            node: identity(output),
            cardX: shell.getBoundingClientRect().x,
            textX: range.getClientRects()[0]?.x,
            text: output.textContent,
          },
        top: viewport?.scrollTop,
        height: panel?.getBoundingClientRect().height,
        progress: summary?.getAttribute('aria-description') === '进行中',
        sweep: title
          ?.getAnimations()
          .find(
            (animation) => 'animationName' in animation && animation.animationName === 'tw-shimmer',
          )?.startTime,
        markerShape: marker?.querySelector('svg')?.innerHTML,
        markerSize: [marker?.getBoundingClientRect().width, marker?.getBoundingClientRect().height],
        titleIndent:
          title && summary && title.getBoundingClientRect().x - summary.getBoundingClientRect().x,
        rows: [...(trace?.querySelectorAll('.tool-activity') ?? [])].map((row) => {
          const header = row.querySelector(':scope > [data-trace-line]');
          const icon = header?.querySelector('[data-slot="trace-icon"] svg');
          const box = header?.getBoundingClientRect();
          return {
            row: identity(row),
            icon: icon && identity(icon),
            shape: icon?.innerHTML,
            text: header?.textContent,
            open: header?.getAttribute('aria-expanded'),
            y: box?.y,
            height: box?.height,
            iconY: icon?.getBoundingClientRect().y,
            iconOpacity: icon && getComputedStyle(icon).opacity,
          };
        }),
      };
    }
    const sample = () => {
      if (!state.running) return;
      state.frames.push(snapshot());
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    return state;
  });
  await page.evaluate(() => {
    window.liveAggregationPhase = 'motion-open';
  });
  await trigger.click();
  await page.waitForTimeout(450);
  const shell = page.locator('.conversation-trace-steps .shell-activity > button').first();
  await shell.waitFor();
  const checkFileGaps = async () => {
    const gaps = await page
      .locator('.conversation-trace-steps .tool-edit-heading')
      .evaluateAll((headings) =>
        headings.map((heading) => {
          const bounds = (selector: string) => {
            const text = document.createRange();
            text.selectNodeContents(heading.querySelector(selector)!);
            return text.getBoundingClientRect();
          };
          return {
            glyph: heading.querySelector('svg')?.getAttribute('data-tool-glyph'),
            gap: bounds('.file-link').left - bounds('.tool-label').right,
          };
        }),
      );
    assert.ok(gaps.some(({ glyph }) => glyph === 'edit'));
    assert.ok(gaps.some(({ glyph }) => glyph === 'write'));
    for (const { glyph, gap } of gaps)
      assert.ok(Math.abs(gap - 6) < 1, `${glyph} filename gap: ${gap}px`);
  };
  await stage('motion-before-receipt');
  await checkFileGaps();
  assert.equal(
    await traceTitle
      .locator('.trace-target-space')
      .evaluate((el) => el.getBoundingClientRect().width),
    6,
  );
  const mirror = await trigger.evaluate((button) => {
    const summary = button.querySelector('svg[data-tool-glyph]')!;
    const entries = button.parentElement!.querySelectorAll(
      '.conversation-trace-steps svg[data-tool-glyph="edit"][data-moving]',
    );
    const pose = (svg: Element) =>
      Array.from(svg.querySelectorAll('[data-part]')).map((part) => ({
        time: part.getAnimations()[0]?.currentTime,
        transform: getComputedStyle(part).transform,
        path: getComputedStyle(part).d,
      }));
    return { header: pose(summary), step: pose(entries[entries.length - 1]!) };
  });
  assert.equal(mirror.header.length, 2);
  assert.ok(mirror.header.every((part) => typeof part.time === 'number'));
  assert.deepEqual(mirror.header, mirror.step);
  await checkShimmer(traceTitle, '3.5em');

  await checkShimmer(shell.locator('[data-slot="trace-title"]'), '3.5em');
  await page.evaluate(() => {
    window.liveAggregationPhase = 'motion-receipt-held';
    window.liveAggregationFixture.holdNativeShellMetadata(true);
    window.liveAggregationFixture.settleNativeShell('execute-live');
  });
  await page.waitForFunction(() => window.liveAggregationFixture.nativeShellMetadataPending() > 0);
  await stage('motion-receipt-held');
  assert.equal(await page.locator('.conversation-trace-steps .shell-output').count(), 0);
  await stage('motion-receipt-continued', () =>
    window.liveAggregationFixture.releaseNativeShellMetadata(),
  );
  await shell.getByText('已运行', { exact: true }).waitFor();
  await checkShimmer(shell.locator('[data-slot="trace-title"]'));
  await page.evaluate(() => {
    window.liveAggregationPhase = 'motion-shell-expanded';
  });
  await clickToolRow(shell);
  await stage('motion-shell-expanded');
  await page.locator('.shell-original-record pre').filter({ hasText: 'check 10:' }).waitFor();
  await page.evaluate(() => {
    window.liveAggregationPhase = 'motion-shell-collapsed';
  });
  await shell.click();
  await stage('motion-shell-collapsed');
  await page.evaluate(() => {
    window.liveAggregationPhase = 'motion-read-failure-held';
    window.liveAggregationFixture.holdNativeShellMetadata();
    window.liveAggregationFixture.settle(1, 'failed', true);
  });
  await page.waitForFunction(() => window.liveAggregationFixture.nativeShellMetadataPending() > 0);
  await stage('motion-read-failure-held');
  await stage('motion-read-failure', () =>
    window.liveAggregationFixture.releaseNativeShellMetadata(),
  );
  const colors = async () =>
    trigger.evaluate((button) => {
      const root = button.parentElement!;
      const title = button.querySelector('[data-slot="trace-title"]')!;
      const error = root.querySelector(
        '.tool-activity-summary[data-status="error"] [data-slot="trace-title"]',
      )!;
      const paint = document.createElement('span').style;
      paint.color = getComputedStyle(error).getPropertyValue('--destructive').trim();
      return {
        header: getComputedStyle(title).color,
        row: getComputedStyle(error).color,
        red: paint.color,
        headerError: !!button.querySelector('[data-status="error"]'),
      };
    });
  const failed = await colors();
  const failureGap = await page
    .locator('.tool-activity-summary[data-status="error"]')
    .first()
    .evaluate((row) => {
      const label = row.querySelector('.tool-label')!;
      return (
        label.nextElementSibling!.getBoundingClientRect().left - label.getBoundingClientRect().right
      );
    });
  assert.ok(Math.abs(failureGap - 6) < 1, 'failed read gap: ' + failureGap);
  assert.equal(failed.row, failed.red);
  assertNeutral(failed.header);
  await checkNeutralIcon(movingIcon);
  await checkShimmer(traceTitle, '3.5em');
  assert.equal(failed.headerError, false);
  assert.notEqual(failed.header, failed.row);
  await stage('motion-tools-settled', () => {
    for (const index of [2, 4, 7, 8, 9, 11, 14])
      window.liveAggregationFixture.settle(index, 'succeeded', true);
  });
  await checkShimmer(traceTitle, '3.5em');
  assert.equal(await sparkles.count(), 0);
  assert.equal(await movingIcon.count(), 0);
  await stage('motion-finished', () => window.liveAggregationFixture.finish());
  await checkFileGaps();
  assert.equal(await trigger.getAttribute('aria-description'), null);
  assert.equal(await sparkles.count(), 0);
  assert.equal(await runningLabel.count(), 0);
  const settled = await colors();
  assert.equal(settled.headerError, false);
  assertNeutral(settled.header);
  await checkNeutralIcon(trigger.locator('svg[data-tool-glyph]'));
  assert.equal(settled.row, failed.row);
  assert.notEqual(settled.header, settled.row);
  await checkShimmer(traceTitle);
  await page.setViewportSize({ width, height: 960 });
  await shell.click();
  await page.locator('.shell-original-record pre').filter({ hasText: 'check 10:' }).waitFor();
  await stage('finished-shell-expanded');
  await page.evaluate(() => {
    window.liveAggregationPhase = 'finished-shell-collapsed';
  });
  await shell.click();
  await stage('finished-shell-collapsed');
  assert.equal(await page.locator('.shell-output').count(), 0);
  const measured = await probe.evaluate((state) => {
    state.running = false;
    return state.frames;
  });
  await Bun.write(path.join(artifact, `${label}-tool-motion.json`), JSON.stringify(measured));
  await cdp.send('Page.stopScreencast');
  report.cases.push({
    theme,
    width,
    errors,
    screenshotFrames: sample.screenshotFrames,
    samples: [],
  });
  assert.deepEqual(errors, []);
  const before = measured.filter((frame) => frame.phase === 'motion-before-receipt').at(-1)!;
  const toolsSettled = measured.filter((frame) => frame.phase === 'motion-tools-settled').at(-1)!;
  const finished = measured.filter((frame) => frame.phase === 'motion-finished').at(-1)!;
  assert.equal(toolsSettled.progress, true);
  assert.equal(toolsSettled.title, '已编辑 src/entry.ts');
  assert.equal(finished.progress, false);
  assert.equal(
    finished.title,
    '已运行 1 条命令 · 已写入 1 个文件 · 已编辑 1 个文件 · 已读取 1 个文件',
  );
  assert.equal(typeof before.sweep, 'number');
  assert.equal(finished.sweep, undefined);
  for (const frame of measured.filter((frame) => frame.progress)) {
    assert.equal(frame.sweep, before.sweep);
    assert.equal(frame.heading, before.heading);
    assert.doesNotMatch(frame.title ?? '', /\d+ (?:个文件|条命令)/);
  }
  assert.ok(before.rows[0]?.shape);
  for (const frame of measured.filter(
    (frame) => frame.phase === 'motion-finished' && !frame.progress,
  )) {
    assert.equal(frame.heading, before.heading);
    assert.equal(frame.title, finished.title);
    // The failed read is absent from the summary. The first confirmed action is a shell command.
    assert.equal(frame.markerShape, before.rows[1]?.shape);
  }
  for (const frame of [before, toolsSettled, finished]) {
    assert.deepEqual(frame.markerSize, [14, 14]);
    assert.equal(frame.titleIndent, before.titleIndent);
  }
  const receiptFrames = measured.filter((frame) =>
    ['motion-receipt-held', 'motion-receipt-continued'].includes(frame.phase),
  );
  assert.equal(before.rows.length, 9);
  assert.ok(receiptFrames.length > 2);
  const rows = (frame: typeof before) =>
    frame.rows.map(({ row, icon, shape, y, height, open, iconY, iconOpacity }) => ({
      row,
      icon,
      shape,
      y,
      height,
      open,
      iconY,
      iconOpacity,
    }));
  for (const frame of receiptFrames) {
    assert.equal(frame.progress, true);
    assert.deepEqual(
      rows(frame),
      rows(before),
      `${frame.phase}: collapsed rows moved or remounted`,
    );
    assert.equal(frame.top, before.top);
  }
  const pendingReadFailure = measured.filter((frame) => frame.phase === 'motion-read-failure-held');
  assert.ok(pendingReadFailure.length > 2);
  assert.ok(
    pendingReadFailure.every((frame) => frame.rows[0]?.icon === before.rows[0]?.icon),
    'the original read icon was replaced while its failed receipt was being verified',
  );
  const readFailure = measured.filter((frame) => frame.phase === 'motion-read-failure');
  assert.ok(readFailure.some((frame) => frame.rows[0]?.open === 'false'));
  assert.ok(
    readFailure.every((frame) => frame.rows[0]?.shape === before.rows[0]?.shape),
    'the read icon changed glyph when the tool failure took over',
  );
  assert.equal(await page.locator('.native-toast-card').count(), 0);
  for (const phase of ['motion-shell', 'finished-shell']) {
    const expanded = measured.filter((frame) => frame.phase === `${phase}-expanded`).at(-1)!.shell;
    const closing = measured.filter(
      (frame) =>
        frame.phase === `${phase}-collapsed` && frame.shell && frame.rows[1]?.open === 'false',
    );
    assert.ok(expanded?.textX && closing.length > 2);
    for (const frame of closing) assert.deepEqual(frame.shell, expanded);
  }
  for (const [phase, direction] of [
    ['motion-shell-expanded', 1],
    ['motion-shell-collapsed', -1],
  ] as const) {
    const frames = measured.filter((frame) => frame.phase === phase);
    assert.ok(frames.every((frame) => frame.rows[1]?.icon === before.rows[1]?.icon));
    const positions = frames.map((frame) => frame.rows[2]!.y!);
    assert.ok(Math.max(...positions) - Math.min(...positions) > 100);
    assert.ok(
      positions.every((y, index) => index === 0 || direction * (y - positions[index - 1]!) >= -1),
      `${phase}: an adjacent collapsed row reversed direction during the animation`,
    );
  }

  await page.setViewportSize({ width, height: 560 });
  await page.reload();
  await page.getByRole('button', { name: 'Session A', exact: true }).click();
  await dismissSummary();
  await page.evaluate(() => {
    const fixture = window.liveAggregationFixture;
    fixture.startNativeShell('execute-live');
    fixture.phaseNativeShell('execute-live', 'running');
    fixture.settleNativeShell('execute-live');
  });
  const standalone = page.locator('.conversation-trace .shell-activity > button').first();
  await standalone.getByText('已运行', { exact: true }).waitFor();
  await checkShimmer(standalone.locator('[data-slot="trace-title"]'), '3.5em');
  await standalone.click();
  const output = page.locator('.shell-output').filter({ hasText: 'check 10:' });
  await output.waitFor({ state: 'visible' });
  const continuity = await page.evaluateHandle(
    (toolBody) => {
      const frames: {
        phase: string | undefined;
        toolIntact: boolean;
        reasoningIntact: boolean;
        textOrigin?: number[];
        settlingAngle?: number;
        settlingFill?: number;
        warning: boolean;
      }[] = [];
      const originalOutput = toolBody.textContent;
      const state = { running: true, frames, thought: null as Element | null };
      const sample = () => {
        if (!state.running) return;
        const settling = document.querySelector(
          '.conversation-reasoning .trace-thought:not(.conversation-trace-progress) .conversation-trace-star',
        );
        const pose = settling && getComputedStyle(settling);
        const line = document.querySelector(
          '.conversation-trace > button > .conversation-trace-line',
        );
        const title = line?.querySelector('[data-slot="trace-title"]');
        const first = title && document.createTreeWalker(title, NodeFilter.SHOW_TEXT).nextNode();
        let textOrigin: number[] | undefined;
        if (line && first) {
          const range = document.createRange();
          range.selectNodeContents(first);
          const text = range.getBoundingClientRect();
          const row = line.getBoundingClientRect();
          textOrigin = [text.x - row.x, text.y - row.y];
        }
        frames.push({
          phase: window.liveAggregationPhase,
          textOrigin,
          settlingAngle: pose ? Number.parseFloat(pose.rotate) || 0 : undefined,
          settlingFill: pose ? Number(pose.fillOpacity) : undefined,
          toolIntact: toolBody.isConnected && toolBody.textContent === originalOutput,
          reasoningIntact:
            !state.thought ||
            (state.thought.isConnected && state.thought.textContent === '原思考正文。'),
          warning: !!document
            .querySelector('.conversation-viewport')
            ?.textContent?.includes('暂时无法读取思考内容'),
        });
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
      return state;
    },
    (await output.elementHandle())!,
  );
  const thinkingSince = await page.evaluate(async () => {
    const since = Number(document.timeline.currentTime);
    await window.liveAggregationFixture.model('motion-thought', 'reasoning');
    return since;
  });
  const thought = page.locator('.conversation-reasoning > button').first();
  await thought.getByText('思考中', { exact: true }).waitFor();
  await checkShimmer(runningLabel);
  await checkShimmer(traceTitle, '1.6em');
  await checkShimmer(thought.locator('[data-slot="trace-title"]'), '1.6em');
  const parts = sparkles.locator(':scope > :is(path, g, circle)');
  await checkNeutralIcon(sparkles);
  await stage('motion-thinking');
  const activeStars = page.locator('svg.conversation-trace-progress .conversation-trace-star');
  const checkSolidStars = async () => {
    const solid = await activeStars.evaluateAll((nodes) =>
      nodes.map((node) => {
        const style = getComputedStyle(node);
        return style.fill === style.color && style.fillOpacity === '1';
      }),
    );
    assert.deepEqual(solid, [true, true]);
  };
  await checkSolidStars();
  const stars = await activeStars.evaluateAll((nodes) =>
    nodes.map(
      (node) => node.getAnimations().find((item) => item instanceof CSSAnimation)?.startTime,
    ),
  );
  assert.equal(stars.length, 2);
  assert.ok(typeof stars[0] === 'number' && stars[0] >= thinkingSince);
  assert.equal(stars[0], stars[1]);
  const partAnimations = () =>
    parts.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).animationName));
  assert.deepEqual(await partAnimations(), [
    'conversation-trace-star-turn',
    'conversation-trace-spark-glow',
    'conversation-trace-dot-glow',
  ]);
  assert.deepEqual(
    await sparkles.evaluate((icon) => {
      const { width, height } = icon.getBoundingClientRect();
      return [width, height];
    }),
    [14, 14],
  );
  const [mainStar, upperStar, lowerStar] = await parts.evaluateAll((nodes) =>
    nodes.map((node) => {
      const { x, y, width, height } = (node as SVGGraphicsElement).getBBox();
      return { x: x + width / 2, y: y + height / 2, width };
    }),
  );
  assert.ok(mainStar && upperStar && lowerStar);
  assert.ok(upperStar.x > mainStar.x && upperStar.y < mainStar.y);
  assert.ok(lowerStar.x < mainStar.x && lowerStar.y > mainStar.y);
  assert.ok(upperStar.width > lowerStar.width * 1.9);
  const samples = await parts.evaluateAll(([star, spark, dot]) => {
    const animations = [star!, spark!, dot!].flatMap((part) =>
      part.getAnimations().filter((item) => item instanceof CSSAnimation),
    );
    for (const animation of animations) animation.pause();
    const durations = animations.map((animation) => animation.effect!.getTiming().duration);
    const positions = () =>
      [spark!, dot!].flatMap((node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [x + width / 2, y + height / 2];
      });
    const centers = positions();
    let maxDrift = 0;
    // Sample 200 poses per cycle, including the seam between the two cycles.
    const frames = Array.from({ length: 400 }, (_, index) => {
      for (const animation of animations) animation.currentTime = (index * 1500) / 200;
      for (const [axis, value] of positions().entries()) {
        maxDrift = Math.max(maxDrift, Math.abs(value - centers[axis]!));
      }
      const main = getComputedStyle(star!);
      return {
        angle: Number.parseFloat(main.rotate),
        scale: Number(main.scale),
        fill: Number(main.fillOpacity),
        upper: Number(getComputedStyle(spark!).opacity),
        lower: Number(getComputedStyle(dot!).opacity),
      };
    });
    for (const animation of animations) animation.play();
    return { durations, frames, maxDrift };
  });
  assert.deepEqual(samples.durations, [1500, 1500, 1500]);
  assert.ok(samples.maxDrift < 0.01, `Small stars moved by ${samples.maxDrift}px`);
  const cycle = samples.frames.slice(0, 200);
  assert.deepEqual(samples.frames.slice(200), cycle);
  assert.deepEqual(cycle[0], { angle: 0, scale: 1, fill: 1, upper: 0.68, lower: 0.62 });
  assert.equal(cycle[42]!.scale, 1.04);
  assert.ok(Math.abs(cycle[60]!.angle - 67.5) < 0.01);
  assert.equal(cycle[120]!.angle, 90);
  assert.deepEqual(cycle.at(-1), { ...cycle[0], angle: 90 });
  // A 900ms quadratic ease-out starts at 200°/s, then slows to a stop.
  let previousAdvance = 1.5;
  for (const [index, frame] of cycle.entries()) {
    const previous = cycle[index - 1] ?? frame;
    const advance = frame.angle - previous.angle;
    assert.ok(advance >= 0 && advance <= previousAdvance + 0.001);
    if (index) previousAdvance = advance;
    assert.ok(Math.abs(frame.scale - previous.scale) < 0.002);
    assert.equal(frame.fill, 1);
  }
  assert.deepEqual(
    [76, 107, 132, 156, 189].map((index) => [cycle[index]!.upper, cycle[index]!.lower]),
    [
      [0.68, 0.62],
      [1, 0.62],
      [0.68, 0.62],
      [0.68, 1],
      [0.68, 0.62],
    ],
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await checkShimmer(runningLabel);
  await checkShimmer(traceTitle);
  assert.equal(await trigger.getAttribute('aria-description'), '进行中');
  assert.deepEqual(await partAnimations(), ['none', 'none', 'none']);
  await checkSolidStars();
  assert.deepEqual(
    await parts.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).opacity)),
    ['1', '0.82', '0.76'],
  );
  await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' });
  await checkShimmer(runningLabel);
  await checkShimmer(traceTitle);
  assert.deepEqual(await partAnimations(), ['none', 'none', 'none']);
  await checkSolidStars();
  await page.emulateMedia({ forcedColors: 'none' });
  await thought.click();
  const firstParagraph = page
    .locator('.conversation-reasoning-body')
    .getByText('原思考正文。', { exact: true });
  await firstParagraph.waitFor({ state: 'visible' });
  assert.equal(await firstParagraph.count(), 1);
  await continuity.evaluate(
    (state, original) => {
      state.thought = original;
    },
    (await firstParagraph.elementHandle())!,
  );
  await stage('motion-reasoning-read-held', async () => {
    // End at the least axis-aligned point, where a snap back is most apparent.
    for (const star of document.querySelectorAll(
      '.conversation-trace-progress .conversation-trace-star',
    )) {
      const turn = star.getAnimations().find((item) => item instanceof CSSAnimation)!;
      turn.pause();
      turn.currentTime = 900 * (1 - Math.SQRT1_2);
      const angle = Number.parseFloat(getComputedStyle(star).rotate);
      if (!(Math.abs(angle - 45) < 0.01)) throw new Error('Expected a mid-turn star');
    }
    const fixture = window.liveAggregationFixture;
    fixture.holdModelOutput();
    await fixture.model('motion-thought', 'reasoning-complete');
    fixture.startNativeShell('execute');
    fixture.phaseNativeShell('execute', 'running');
  });
  await page.waitForFunction(() => window.liveAggregationFixture.modelOutputPending() > 0);
  await page.locator('.shell-activity [data-status="running"]').first().waitFor();
  await thought.getByText('已思考', { exact: true }).waitFor();
  await thought.locator('.conversation-trace-star').evaluate(async (star) => {
    await Promise.all(star.getAnimations().map((animation) => animation.finished));
  });
  await checkNeutralIcon(thought.locator('svg.trace-thought'));
  assert.equal(await sparkles.count(), 0);
  assert.equal(await movingIcon.getAttribute('data-tool-glyph'), 'shell');
  await checkShimmer(traceTitle, '3.5em');
  await checkShimmer(thought.locator('[data-slot="trace-title"]'));
  const continuityFrames = await continuity.evaluate((state) => {
    state.running = false;
    return state.frames;
  });
  const origins = continuityFrames.flatMap((frame) => (frame.textOrigin ? [frame.textOrigin] : []));
  assert.ok(origins.length > 2);
  assert.equal(origins[0]![0], 20);
  for (const origin of origins)
    assert.deepEqual(origin, origins[0], 'trace text moved during handoff');
  const settling = continuityFrames.flatMap(({ settlingAngle }) =>
    settlingAngle === undefined ? [] : [Math.min(settlingAngle, 90 - settlingAngle)],
  );
  assert.ok(
    settling.some((angle) => angle > 1 && angle < 44),
    'star skipped its return to rest',
  );
  assert.ok(settling.every((angle, i) => !i || angle <= settling[i - 1]! + 0.01));
  assert.ok(
    continuityFrames.every(({ settlingFill }) => settlingFill === undefined || settlingFill === 1),
    'star lost its solid fill while settling',
  );
  assert.deepEqual(
    await thought.locator('.conversation-trace-star').evaluate((star) => {
      const { rotate, fillOpacity, fill, color } = getComputedStyle(star);
      return { rotate, fillOpacity, inheritsColor: fill === color };
    }),
    { rotate: 'none', fillOpacity: '1', inheritsColor: true },
  );
  assert.ok(
    continuityFrames.filter(({ phase }) => phase === 'motion-reasoning-read-held').length > 2,
  );
  assert.ok(
    continuityFrames.every(
      ({ toolIntact, reasoningIntact, warning }) => toolIntact && reasoningIntact && !warning,
    ),
    `open content briefly changed: ${JSON.stringify(
      continuityFrames
        .filter((frame) => !frame.toolIntact || !frame.reasoningIntact || frame.warning)
        .slice(0, 5),
    )}`,
  );
  await stage('motion-reasoning-read-resumed', () =>
    window.liveAggregationFixture.releaseModelOutput(),
  );
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.conversation-reasoning-body .reasoning-text')].some(
      (node) =>
        node.textContent === '原思考正文。\n\n已核对后续记录。' &&
        node.getBoundingClientRect().height > 0,
    ),
  );
  await output.waitFor({ state: 'visible' });
  await Bun.write(
    path.join(artifact, `${label}-open-content-motion.json`),
    JSON.stringify(continuityFrames),
  );

  await page.goto(`${server.url}?tool-motion`);
  await page.getByRole('button', { name: 'Session A', exact: true }).click();
  await dismissSummary();
  const draft = page.getByRole('textbox', { name: '当前会话私有草稿' });
  await draft.fill('重连期间保留的草稿');
  const retryRow = page.locator('.model-connection');
  const retryTitle = retryRow.locator('[data-slot="trace-title"]');
  const signal = retryRow.locator('[data-tool-glyph="reconnect"]');
  await stage('reconnect-initial-thought', () =>
    window.liveAggregationFixture.model('retry-1', 'reasoning'),
  );
  await stage('reconnect-wait', () => window.liveAggregationFixture.modelAttempt(1, 'failed'));
  assert.equal(await retryRow.count(), 0);
  await stage('reconnect-first', () => window.liveAggregationFixture.modelAttempt(2, 'running'));
  await checkShimmer(retryTitle, '3.5em');
  await checkNeutralIcon(signal);
  assert.ok(await draft.evaluate((node) => node === document.activeElement));
  const waves = await signal.evaluate((svg) => {
    const arcs = [...svg.querySelectorAll('[data-part]')];
    const tracks = arcs.map((arc) => arc.getAnimations()[0]!);
    const frames = [0.2, 0.37, 0.6, 1].map((phase) => {
      for (const track of tracks) {
        track.pause();
        track.currentTime = Number(track.effect!.getTiming().duration) * phase;
      }
      return arcs.map((arc) => Number(getComputedStyle(arc).opacity) > 0.8);
    });
    for (const track of tracks) track.play();
    return frames;
  });
  assert.deepEqual(waves, [
    [true, false, false],
    [true, true, false],
    [true, true, true],
    [false, false, false],
  ]);
  const details = retryRow.locator('button');
  await details.press('Enter');
  const cause = retryRow.locator('.turn-failure-details');
  await cause.getByText(/连接在传输过程中中断/u).waitFor();
  const retryFrames = await retryRow.evaluateHandle((row) => {
    const state = { frames: 0, stable: true, stop: false };
    const tracks = row
      .getAnimations({ subtree: true })
      .filter((track) => track.effect?.getTiming().iterations === Infinity);
    const sample = () => {
      if (state.stop) return;
      state.frames++;
      state.stable &&=
        row.isConnected &&
        document.querySelectorAll('.model-connection').length === 1 &&
        tracks.length === 4 &&
        tracks.every((track) => track.playState === 'running');
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    return state;
  });
  await stage('reconnect-backoff', () => window.liveAggregationFixture.modelAttempt(2, 'failed'));
  await checkShimmer(retryTitle, '3.5em');
  assert.match(await cause.innerText(), /连接在传输过程中中断/u);
  await stage('reconnect-next', () => window.liveAggregationFixture.modelAttempt(3, 'running'));
  await cause.getByText(/连接模型服务超时/u).waitFor();
  const uninterrupted = await retryFrames.evaluate((state) => {
    state.stop = true;
    return state.stable && state.frames > 1;
  });
  assert.ok(uninterrupted, 'The same reconnect row, shimmer and signal should survive retries');
  assert.equal(await retryRow.count(), 1);
  assert.equal(await details.getAttribute('aria-expanded'), 'true');
  assert.ok(await details.evaluate((node) => node === document.activeElement));
  await checkShimmer(retryTitle, '3.5em');
  assert.equal(await retryRow.locator('[data-moving]').count(), 1);
  for (const media of [
    { reducedMotion: 'reduce' },
    { reducedMotion: 'no-preference', forcedColors: 'active' },
  ] as const) {
    await page.emulateMedia(media);
    await checkShimmer(retryTitle);
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.model-connection [data-part]')].every(
        (arc) => !arc.getAnimations().length,
      ),
    );
  }
  await page.emulateMedia({ forcedColors: 'none' });
  await checkShimmer(retryTitle, '3.5em');
  await stage('reconnect-output', () =>
    window.liveAggregationFixture.model('retry-3', 'reasoning'),
  );
  await page.getByText('思考中', { exact: true }).first().waitFor();
  assert.equal(await retryRow.count(), 1);
  await checkShimmer(retryTitle);
  assert.equal(await signal.evaluate((svg) => svg.getAnimations({ subtree: true }).length), 0);
  await details.press('Enter');
  await cause.waitFor({ state: 'hidden' });
  const resumedThought = page.locator('.conversation-trace-trigger').last();
  await resumedThought.press('Enter');
  const resumedBody = page
    .locator('.conversation-reasoning-body')
    .getByText('原思考正文。', { exact: true });
  await resumedBody.waitFor();
  assert.equal(await resumedBody.count(), 1);
  const reading = await resumedBody.evaluateHandle((body) => {
    const focus = document.activeElement;
    const row = document.querySelector('.model-connection')!;
    const state = { stop: false, frames: 0, stable: true };
    const sample = () => {
      if (state.stop) return;
      state.frames++;
      state.stable &&=
        document.activeElement === focus &&
        body.isConnected &&
        body.getBoundingClientRect().height > 0 &&
        row.isConnected &&
        document.querySelectorAll('.model-connection').length === 1 &&
        !!(row.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING);
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    return state;
  });
  await stage('reconnect-interrupted-again', () =>
    window.liveAggregationFixture.modelAttempt(3, 'failed'),
  );
  await checkShimmer(retryTitle);
  await stage('reconnect-resumed', () => window.liveAggregationFixture.modelAttempt(4, 'running'));
  await checkShimmer(retryTitle, '3.5em');
  assert.equal(await resumedThought.getAttribute('aria-expanded'), 'true');
  assert.ok(
    await reading.evaluate((state) => {
      state.stop = true;
      return state.stable && state.frames > 1;
    }),
    'Reading an open thought must survive the next disconnect and retry',
  );
  assert.equal(await draft.inputValue(), '重连期间保留的草稿');
  assert.equal(await page.getByText(/草稿尚未确认保存/u).count(), 0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${server.url}?island=conversation-spacing`);
  const turn = page.locator('.conversation-trace-turn:has(.agent-turn-summary)');
  const time = turn.locator('.agent-turn-summary');
  await clickToolRow(time);
  const group = turn.locator('.conversation-trace > .conversation-trace-trigger');
  await group.waitFor();
  const spacing = await turn.evaluate((entry) => {
    const rows = [
      ...entry.querySelectorAll(
        '.agent-turn-summary, [data-direct-step] .tool-activity-step, ' +
          '.model-connection > .tool-activity-summary, ' +
          '.child-agent-creation-link > .tool-activity-summary, ' +
          '.conversation-trace > .conversation-trace-trigger, .agent-turn-final .typeset-chat',
      ),
    ];
    const bounds = rows.map((row) => row.getBoundingClientRect());
    const style = getComputedStyle(rows[0]!);
    const reconnect = entry.querySelector('.model-connection [data-slot="trace-title"]')!;
    return {
      gap: Math.round(parseFloat(style.fontSize) * 0.8),
      lineHeight: parseFloat(style.lineHeight),
      text: reconnect.textContent,
      textChildren: reconnect.childElementCount,
      reconnectColor: getComputedStyle(reconnect).color,
      toolColor: getComputedStyle(rows[1]!).color,
      rows: rows.map((row, index) => ({
        title: row.textContent,
        height: bounds[index]!.height,
        gapBefore: index ? bounds[index]!.top - bounds[index - 1]!.bottom : null,
      })),
    };
  });
  assert.equal(spacing.text, '模型已返回回复 · 第 1/5 次重试');
  assert.equal(spacing.textChildren, 0);
  assert.equal(spacing.reconnectColor, spacing.toolColor);
  assert.equal(spacing.rows.length, 6, JSON.stringify(spacing));
  for (const row of spacing.rows.slice(0, -1)) {
    assert.ok(Math.abs(row.height - spacing.lineHeight) < 0.1, JSON.stringify(row));
  }
  for (const row of spacing.rows) {
    if (row.gapBefore !== null)
      assert.ok(Math.abs(row.gapBefore - spacing.gap) < 0.1, JSON.stringify(row));
  }
  const creation = turn.locator('.child-agent-creation-line');
  const cat = creation.locator(':scope > :first-child [data-agent-glyph="cat"]');
  const tracks = () => cat.evaluate((svg) => svg.getAnimations({ subtree: true }).length);
  assert.equal(await tracks(), 0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-agent-glyph="cat"]')?.getAnimations({ subtree: true })
        .length === 3,
  );
  await page.emulateMedia({ forcedColors: 'active' });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-agent-glyph="cat"]')?.getAnimations({ subtree: true })
        .length === 0,
  );
  await page.emulateMedia({ forcedColors: 'none' });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-agent-glyph="cat"]')?.getAnimations({ subtree: true })
        .length === 3,
  );
  const positions = () =>
    creation.evaluate((line) => {
      const icon = line.querySelector('[data-child-icon="0"]')!.getBoundingClientRect();
      const name = line.querySelector('.tool-agent-name')!.getBoundingClientRect();
      return [
        icon.left - line.getBoundingClientRect().left,
        icon.width,
        name.left - icon.right,
        name.top,
      ];
    });
  const working = await positions();
  assert.deepEqual(working.slice(0, 3), [0, 14, 6]);
  const drawing = await cat.innerHTML();
  await creation.screenshot({ path: path.join(artifact, `${label}-child-working.png`) });
  await page.evaluate(() => window.finishSpacingChild());
  await creation.getByText('已完成', { exact: true }).waitFor();
  assert.equal(await tracks(), 0);
  assert.deepEqual(await positions(), working);
  assert.equal(await cat.innerHTML(), drawing);
  await creation.screenshot({ path: path.join(artifact, `${label}-child-done.png`) });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await clickToolRow(turn.locator('.tool-activity-step .file-link'));
  await clickToolRow(group);
  await turn.locator('.conversation-trace-steps').waitFor();
  const expandedGap = await turn.evaluate(
    (entry) =>
      entry.querySelector('.agent-turn-final .typeset-chat')!.getBoundingClientRect().top -
      entry
        .querySelector('.conversation-trace:has(> .conversation-trace-trigger)')!
        .getBoundingClientRect().bottom,
  );
  assert.ok(Math.abs(expandedGap - spacing.gap) < 0.1, `expanded gap: ${expandedGap}`);
  await clickToolRow(turn.locator('.conversation-trace-steps .tool-edit-heading'));
  const notice = page.locator('.agent-result-opening');
  const reportButton = notice.locator(':scope > button');
  await clickToolRow(reportButton);
  const child = notice.locator('.child-agent-creation-link');
  await clickToolRow(child);
  assert.equal(await child.locator('[data-moving]').count(), 0);
  await page.screenshot({ path: path.join(artifact, `${label}-tool-rows.png`) });
  await child.press('Shift+Tab');
  assert.equal(
    await reportButton.evaluate(
      (node) => node.matches(':focus-visible') && getComputedStyle(node).outlineStyle !== 'none',
    ),
    true,
  );
  await verifyChildIcons(page, label);
  assert.deepEqual(errors, []);
  await page.close();
}
