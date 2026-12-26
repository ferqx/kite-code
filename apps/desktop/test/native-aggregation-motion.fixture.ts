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
  const parts = sparkles.locator(':scope > :is(path, g, circle)');
  const partAnimations = () =>
    parts.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).animationName));
  const runningLabel = page.locator('.agent-turn-running > [role="status"]');
  const traceTitle = trigger.locator('[data-slot="trace-title"]');
  const checkShimmer = async (target: Locator, spread?: '1.6em' | '3.5em') => {
    const style = await target.evaluate((node) => {
      const css = getComputedStyle(node);
      return {
        name: css.animationName,
        duration: css.animationDuration,
        spread: css.getPropertyValue('--shimmer-spread').trim(),
        peak: css.getPropertyValue('--shimmer-color').trim(),
        gradient: css.backgroundImage !== 'none',
        transparent: css.webkitTextFillColor === 'rgba(0, 0, 0, 0)',
      };
    });
    assert.equal(style.name, spread ? 'tw-shimmer' : 'none');
    assert.equal(style.gradient, !!spread);
    assert.equal(style.transparent, !!spread);
    if (spread) {
      assert.equal(style.duration, '1.35s');
      assert.equal(style.spread, spread);
      assert.equal(style.peak, theme === 'light' ? 'black' : 'white');
    }
  };
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  assert.equal(await trigger.getAttribute('aria-description'), '进行中');
  await checkShimmer(runningLabel);
  await checkShimmer(traceTitle, '3.5em');
  await checkShimmer(page.locator('.agent-turn-running'));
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
  assert.ok(upperStar.width >= lowerStar.width * 2);
  const samples = await parts.evaluateAll(([star, spark, dot]) => {
    const animations = [star!, spark!, dot!].flatMap((part) => part.getAnimations());
    for (const animation of animations) animation.pause();
    const frames = [0, 360, 720, 800, 1080, 1320, 1560, 1800, 2000, 2360, 3080, 3560].map(
      (time) => {
        for (const animation of animations) animation.currentTime = time;
        return [
          getComputedStyle(star!).rotate,
          getComputedStyle(star!).fillOpacity,
          getComputedStyle(spark!).opacity,
          getComputedStyle(dot!).opacity,
        ];
      },
    );
    for (const animation of animations) animation.play();
    return frames;
  });
  assert.deepEqual(samples, [
    ['0deg', '0.12', '0.35', '0.35'],
    ['90deg', '1', '0.35', '0.35'],
    ['180deg', '0.12', '0.35', '0.35'],
    ['180deg', '0.12', '0.35', '0.35'],
    ['180deg', '0.12', '1', '0.35'],
    ['180deg', '0.12', '0.35', '0.35'],
    ['180deg', '0.12', '0.35', '1'],
    ['180deg', '0.12', '0.35', '0.35'],
    ['180deg', '0.12', '0.35', '0.35'],
    ['270deg', '1', '0.35', '0.35'],
    ['360deg', '0.12', '1', '0.35'],
    ['360deg', '0.12', '0.35', '1'],
  ]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await checkShimmer(runningLabel);
  await checkShimmer(traceTitle);
  assert.equal(await trigger.getAttribute('aria-description'), '进行中');
  assert.deepEqual(await partAnimations(), ['none', 'none', 'none']);
  assert.deepEqual(
    await parts.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).opacity)),
    ['1', '1', '1'],
  );
  await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' });
  await checkShimmer(runningLabel);
  await checkShimmer(traceTitle);
  assert.deepEqual(await partAnimations(), ['none', 'none', 'none']);
  await page.emulateMedia({ forcedColors: 'none' });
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
  await stage('motion-before-receipt');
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
  await stage('motion-tools-settled', () => {
    for (const index of [2, 4, 7, 8, 9, 11, 14])
      window.liveAggregationFixture.settle(index, 'succeeded', true);
  });
  await stage('motion-finished', () => {
    const star = document.querySelector('.conversation-trace-star');
    const animation = star?.getAnimations()[0];
    if (!animation) throw new Error('missing running star before settlement');
    animation.currentTime = 360;
    window.liveAggregationFixture.finish();
  });
  assert.equal(await trigger.getAttribute('aria-description'), null);
  assert.equal(await sparkles.count(), 0);
  assert.equal(await runningLabel.count(), 0);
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
  assert.equal(finished.title, '已运行 1 条命令 · 已修改 2 个文件 · 已读取 1 个文件');
  for (const frame of measured.filter((frame) => frame.progress)) {
    assert.equal(frame.heading, before.heading);
    assert.doesNotMatch(frame.title ?? '', /\d+ (?:个文件|条命令)/);
  }
  assert.ok(before.rows[0]?.shape);
  for (const frame of measured.filter(
    (frame) => frame.phase === 'motion-finished' && !frame.progress,
  )) {
    assert.equal(frame.heading, before.heading);
    assert.equal(frame.title, finished.title);
    assert.equal(frame.markerShape, before.rows[0]?.shape);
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
  await standalone.click();
  const output = page.locator('.shell-output').filter({ hasText: 'check 10:' });
  await output.waitFor({ state: 'visible' });
  const continuity = await page.evaluateHandle(
    (toolBody) => {
      const frames: {
        phase: string | undefined;
        toolIntact: boolean;
        reasoningIntact: boolean;
        warning: boolean;
      }[] = [];
      const originalOutput = toolBody.textContent;
      const state = { running: true, frames, thought: null as Element | null };
      const sample = () => {
        if (!state.running) return;
        frames.push({
          phase: window.liveAggregationPhase,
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
  await page.evaluate(() => window.liveAggregationFixture.model('motion-thought', 'reasoning'));
  const thought = page.locator('.conversation-reasoning > button').first();
  await thought.getByText('思考中', { exact: true }).waitFor();
  await checkShimmer(runningLabel);
  await checkShimmer(traceTitle, '1.6em');
  await checkShimmer(thought.locator('[data-slot="trace-title"]'), '1.6em');
  await thought.click();
  const firstParagraph = page.getByText('原思考正文。', { exact: true });
  await firstParagraph.waitFor({ state: 'visible' });
  await continuity.evaluate(
    (state, original) => {
      state.thought = original;
    },
    (await firstParagraph.elementHandle())!,
  );
  await stage('motion-reasoning-read-held', async () => {
    const fixture = window.liveAggregationFixture;
    fixture.holdModelOutput();
    await fixture.model('motion-thought', 'reasoning-complete');
    fixture.startNativeShell('execute');
    fixture.phaseNativeShell('execute', 'running');
  });
  await page.waitForFunction(() => window.liveAggregationFixture.modelOutputPending() > 0);
  await page.locator('.shell-activity [data-status="running"]').first().waitFor();
  await thought.getByText('已思考', { exact: true }).waitFor();
  await checkShimmer(thought.locator('[data-slot="trace-title"]'));
  const continuityFrames = await continuity.evaluate((state) => {
    state.running = false;
    return state.frames;
  });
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
  await page.screenshot({ path: path.join(artifact, `${label}-tool-rows.png`) });
  await child.press('Shift+Tab');
  assert.equal(
    await reportButton.evaluate(
      (node) => node.matches(':focus-visible') && getComputedStyle(node).outlineStyle !== 'none',
    ),
    true,
  );
  assert.deepEqual(errors, []);
  await page.close();
}
