import assert from 'node:assert/strict';
import path from 'node:path';
import type { NativeToolMessageRequest } from '../src/tool-messages-bridge';
import {
  artifact,
  nativeShell,
  nativeShellCase,
  report,
  type Sample,
  server,
} from './native-aggregation-session.fixture';

export async function verifyShell(sample: {
  theme: 'light' | 'dark';
  width: number;
  page: import('playwright').Page;
  errors: string[];
  label: string;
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
  const { page, errors, label, cdp, stage, commandPreviewGeometry, iconChecks, defaultIcon } =
    sample;
  const allCases = [
    { kind: 'launch', title: '已请求运行', footer: /已受理/, success: false },
    { kind: 'read', title: '已读取输出', footer: /执行中/, success: false },
    { kind: 'wait', title: '等待命令', footer: /等待超时.*命令仍在运行/, success: false },
    { kind: 'stop', title: '已请求停止', footer: /已请求停止.*等待结束/, success: false },
    { kind: 'execute', title: '已运行', footer: /^成功$/, success: true },
    { kind: 'execute-large', title: '已运行', footer: /^成功$/, success: true },
    { kind: 'execute-model-late', title: '已运行', footer: /^成功$/, success: true },
    {
      kind: 'execute-failed',
      title: '命令执行失败',
      footer: /^已执行 · 非零退出 · 退出码 7$/,
      success: false,
    },
    { kind: 'execute-unknown', title: '运行命令', footer: /结果未知/, success: false },
    { kind: 'execute-rejected', title: '运行命令', footer: null, success: false },
    { kind: 'execute-live', title: '已运行', footer: /^成功$/, success: true },
  ] as const;
  const cases = allCases.filter((entry) => !nativeShellCase || entry.kind === nativeShellCase);
  assert.ok(cases.length > 0, 'unknown Native Shell case filter');
  const verified = [];
  const priorNativeSamples: Sample[] = [];
  const priorNativeRequests: Extract<NativeToolMessageRequest, { method: 'toolMessages.list' }>[] =
    [];
  let coldVerification: unknown;
  for (const [index, entry] of cases.entries()) {
    const expected = await page.evaluate((kind) => {
      window.liveAggregationPhase = `native-${kind}-live`;
      return window.liveAggregationFixture.startNativeShell(kind);
    }, entry.kind);
    const aggregate = page.locator('.conversation:visible .tool-activity-aggregate').first();
    await aggregate.waitFor();
    if (
      (await aggregate.locator(':scope > .tool-activity-summary').getAttribute('aria-expanded')) ===
      'false'
    )
      await aggregate.locator(':scope > .tool-activity-summary').click();
    const item = aggregate.locator('.tool-activity-steps > .shell-activity').nth(index);
    await item.waitFor();
    await item.locator(':scope > .tool-activity-summary').click();
    await stage(`native-${entry.kind}-live-open`);
    if (index === 0) {
      const process = page.locator('.agent-turn-summary').first();
      const processNode = await process.elementHandle();
      await defaultIcon('turn disclosure', process.locator('.agent-turn-chevron'), process, {
        height: 32,
      });
      await process.focus();
      await page.keyboard.press('Enter');
      await stage('icons-turn-collapsed');
      assert.equal(await process.getAttribute('aria-expanded'), 'false');
      await page.keyboard.press('Enter');
      await stage('icons-turn-reopened');
      assert.equal(await process.getAttribute('aria-expanded'), 'true');
      assert.ok(await process.evaluate((node, original) => node === original, processNode));
      assert.equal(
        await item.locator(':scope > .tool-activity-summary').getAttribute('aria-expanded'),
        'true',
      );
      const settings = page.getByRole('button', { name: '打开设置', exact: true });
      const tasks = page.getByRole('button', { name: '定时任务', exact: true });
      const taskBounds = await tasks.boundingBox();
      assert.ok(taskBounds);
      await defaultIcon('settings', settings.locator('svg'), settings, {
        width: taskBounds.width,
        height: 32,
      });
    }
    const liveNode = await item.elementHandle();
    assert.ok(liveNode);
    const livePhases = [];
    let commandReadingOffset: number | undefined;
    let liveCommandGeometry: unknown;
    if (entry.kind === 'execute-live') {
      const viewportBefore = await item.locator('.shell-output-viewport').elementHandle();
      assert.ok(viewportBefore);
      for (const phase of ['queued', 'auto', 'human', 'running'] as const) {
        if (phase !== 'queued')
          await page.evaluate(
            (phase) => window.liveAggregationFixture.phaseNativeShell('execute-live', phase),
            phase,
          );
        await page.waitForFunction(
          (command) => document.querySelector('.shell-command-text')?.textContent === command,
          expected.command,
        );
        await stage(`native-execute-live-${phase}`);
        const state = await item.evaluate(
          (node, { before, viewportBefore }) => ({
            sameNode: node === before,
            sameViewport: node.querySelector('.shell-output-viewport') === viewportBefore,
            expanded: node.querySelector('.tool-activity-summary')?.getAttribute('aria-expanded'),
            title: node.querySelector('.tool-activity-title')?.textContent,
            approval:
              node.querySelector('.tool-approval')?.getAttribute('aria-label') ??
              node.querySelector('.tool-approval')?.textContent ??
              '',
            approvalText: node.querySelector('.tool-approval')?.textContent ?? '',
            command: node.querySelector('.shell-command-text')?.textContent,
            headerHeight: node.querySelector('.shell-output-header')?.getBoundingClientRect()
              .height,
            successChecks: node.querySelectorAll('.shell-result-icon').length,
          }),
          { before: liveNode, viewportBefore },
        );
        assert.ok(
          state.sameNode && state.sameViewport && state.expanded === 'true',
          `live Shell ${phase} replaced or collapsed its card`,
        );
        assert.equal(
          state.command,
          expected.command,
          `live Shell ${phase} lost original Unicode/multiline command`,
        );
        assert.equal(state.headerHeight, 52, `live Shell ${phase} changed header height`);
        assert.equal(state.successChecks, 0, `live Shell ${phase} falsely reported success`);
        if (phase === 'auto') assert.equal(state.approval, '正在自动审批');
        if (phase === 'human') assert.match(state.approval, /等待人工/);
        if (phase === 'running') assert.equal(state.approval, '已人工批准');
        assert.equal(state.approvalText, '', `live Shell ${phase} displayed approval text`);
        if (phase === 'running') {
          const marker = item.locator('.tool-approval-approved');
          const summary = item.locator(':scope > .tool-activity-summary');
          const geometry = async () => ({
            summary: await summary.boundingBox(),
            header: await item.locator('.shell-output-header').boundingBox(),
            marker: await marker.boundingBox(),
          });
          const beforeTooltip = await geometry();
          const icon = await marker.locator('svg').boundingBox();
          assert.equal(icon?.width, 14);
          assert.equal(icon?.height, 14);
          const chevron = await summary.locator('.tool-activity-chevron').boundingBox();
          assert.ok(
            beforeTooltip.marker &&
              chevron &&
              beforeTooltip.marker.x + beforeTooltip.marker.width <= chevron.x,
            'approved marker is not between command and chevron',
          );
          const tooltip = page.locator('.tool-approval-tooltip:not([data-state="closed"])');
          await marker.hover();
          await tooltip.waitFor({ state: 'visible' });
          assert.match((await tooltip.textContent()) ?? '', /已人工批准/);
          await stage('native-execute-live-approved-hover');
          assert.deepEqual(
            await geometry(),
            beforeTooltip,
            'approval hover tooltip displaced tool geometry',
          );
          await page.mouse.move(5, 5, { steps: 8 });
          await stage('native-execute-live-approved-pointer-exit');
          await Bun.write(
            path.join(artifact, `${label}-approval-pointer-exit.json`),
            JSON.stringify(
              await summary.evaluate((node) => ({
                activeClass: document.activeElement?.className,
                focusVisible: node.matches(':focus-visible'),
                hovered: node.matches(':hover'),
                tooltipOpen: !!document.querySelector(
                  '.tool-approval-tooltip:not([data-state="closed"])',
                ),
              })),
              null,
              2,
            ),
          );
          await tooltip.waitFor({ state: 'hidden' });
          await summary.focus();
          await page.keyboard.press('Shift+Tab');
          await page.keyboard.press('Tab');
          await tooltip.waitFor({ state: 'visible' });
          assert.ok(
            await summary.evaluate((node) => document.activeElement === node),
            'keyboard did not reach approved tool summary',
          );
          await stage('native-execute-live-approved-keyboard');
          assert.deepEqual(
            await geometry(),
            beforeTooltip,
            'approval focus tooltip displaced tool geometry',
          );
          await page.keyboard.press('Escape');
          await tooltip.waitFor({ state: 'hidden' });
          assert.ok(
            await summary.evaluate((node) => document.activeElement === node),
            'Escape moved focus away from tool summary',
          );
          assert.equal(
            await summary.getAttribute('aria-expanded'),
            'true',
            'approval tooltip changed tool disclosure',
          );
          await stage('native-execute-live-approved-tooltip-closed');
          await page.keyboard.press('Tab');
        }
        const { command: _command, ...readingState } = state;
        livePhases.push({ phase, ...readingState, commandLength: state.command?.length });
      }
      liveCommandGeometry = await commandPreviewGeometry(item);
      const outer = aggregate.locator('.tool-activity-viewport').first();
      await outer.focus();
      await page.keyboard.press('Home');
      await stage('native-execute-live-command-start');
      await page.keyboard.press('PageDown');
      await stage('native-execute-live-command-reading');
      commandReadingOffset = await outer.evaluate((node) => node.scrollTop);
    }
    await page.evaluate((kind) => {
      window.liveAggregationPhase = `native-${kind}-receipt`;
      window.liveAggregationFixture.holdNativeShellMetadata();
      window.liveAggregationFixture.settleNativeShell(kind);
    }, entry.kind);
    await page.waitForFunction(
      () => window.liveAggregationFixture.nativeShellMetadataPending() > 0,
    );
    await stage(`native-${entry.kind}-metadata-pending`);
    const pendingRow = aggregate.locator('.tool-activity-steps > .tool-activity').nth(index);
    const pendingNode = await pendingRow.elementHandle();
    assert.ok(pendingNode);
    const pending = await page.evaluate(
      ({ before, current }) => ({
        sameNode: before === current,
        beforeConnected: before.isConnected,
        className: current.className,
        title: current.querySelector('.tool-activity-title')?.textContent,
        expanded: current.querySelector('.tool-activity-summary')?.getAttribute('aria-expanded'),
        card: !!current.querySelector('.shell-output'),
        consoleText: current.querySelector('.shell-console-output')?.textContent ?? '',
        cardText: current.querySelector('.shell-output')?.textContent ?? '',
        command: current.querySelector('.shell-command-text')?.textContent ?? null,
        outerScrollTop: current.closest('.tool-activity-viewport')?.scrollTop,
      }),
      { before: liveNode, current: pendingNode },
    );
    await page.evaluate((kind) => {
      window.liveAggregationPhase = `native-${kind}-metadata-released`;
      window.liveAggregationFixture.releaseNativeShellMetadata();
    }, entry.kind);
    if (entry.kind === 'execute-model-late') {
      await page.waitForFunction(() =>
        document.querySelector('.shell-result')?.textContent?.includes('成功'),
      );
      await page.waitForFunction(
        (command) => document.querySelector('.shell-command-text')?.textContent === command,
        expected.command,
      );
      await stage('native-execute-model-late-authoritative-first-read');
      const lateOutput = item.locator('.shell-output-viewport');
      const originalViewport = await lateOutput.elementHandle();
      assert.ok(originalViewport);
      await aggregate.locator('.tool-activity-viewport').first().focus();
      await page.keyboard.press('End');
      await page.waitForFunction(() => {
        const node = document.querySelector('.tool-activity-viewport');
        return !!node && node.scrollHeight - node.clientHeight - node.scrollTop <= 1;
      });
      await lateOutput.focus();
      await page.keyboard.press('Home');
      await page.waitForFunction(
        () => (document.querySelector<HTMLElement>('.shell-output-viewport')?.scrollTop ?? 1) <= 1,
      );
      await stage('native-execute-model-late-manual-reading');
      const readLateModel = () =>
        item.evaluate(
          (node, { before, originalViewport }) => ({
            sameNode: node === before,
            beforeConnected: before.isConnected,
            sameViewport: node.querySelector('.shell-output-viewport') === originalViewport,
            scrollTop: node.querySelector('.shell-output-viewport')?.scrollTop ?? 0,
            scrollHeight: node.querySelector('.shell-output-viewport')?.scrollHeight ?? 0,
            viewportHeight: node.querySelector('.shell-output-viewport')?.clientHeight ?? 0,
            title: node.querySelector('.tool-activity-title')?.textContent,
            command: node.querySelector('.shell-command-text')?.textContent ?? null,
            footer: node.querySelector('.shell-result')?.textContent,
            rawVisible:
              node.querySelector('.shell-output')?.textContent?.includes('"execution"') ?? false,
            expanded: node.querySelector('.tool-activity-summary')?.getAttribute('aria-expanded'),
          }),
          { before: liveNode, originalViewport },
        );
      const beforeModel = await readLateModel();
      const readsBeforeModel = (
        await page.evaluate(() => window.liveAggregationFixture.nativeShellMetadataPages())
      ).length;
      assert.equal(
        beforeModel.command,
        expected.command,
        'exact Tool input waited for Model completion',
      );
      assert.equal(beforeModel.rawVisible, false, 'exact Tool input retained original JSON');
      const completedModel = await page.evaluate(() =>
        window.liveAggregationFixture.completeNativeShellModel('execute-model-late'),
      );
      await stage('native-execute-model-late-model-complete');
      await stage('native-execute-model-late-after-complete');
      const afterModel = await readLateModel();
      const readsAfterModel = (
        await page.evaluate(() => window.liveAggregationFixture.nativeShellMetadataPages())
      ).length;
      await Bun.write(
        path.join(artifact, `${label}-native-late-model.json`),
        JSON.stringify(
          {
            beforeModel,
            afterModel,
            completedModel,
            readsBeforeModel,
            readsAfterModel,
            metadataPages: await page.evaluate(() =>
              window.liveAggregationFixture.nativeShellMetadataPages(),
            ),
            samples: await page.evaluate(() => window.liveAggregationSamples),
          },
          null,
          2,
        ),
      );
      assert.equal(
        afterModel.command,
        expected.command,
        'Native Shell lost its authoritative command after Model history completed',
      );
      assert.equal(
        readsAfterModel,
        readsBeforeModel,
        'completed matching Model history redownloaded authoritative Tool input',
      );
      assert.ok(
        afterModel.sameNode && afterModel.beforeConnected && afterModel.expanded === 'true',
        'Native Shell Model completion replaced or collapsed the opened tool',
      );
      assert.equal(
        afterModel.rawVisible,
        false,
        'Native Shell retained raw JSON after verification',
      );
      assert.ok(
        afterModel.sameViewport && afterModel.scrollHeight > afterModel.viewportHeight,
        'Native Shell Model completion replaced or lost the scroll viewport',
      );
      assert.equal(
        afterModel.scrollTop,
        beforeModel.scrollTop,
        'Native Shell Model completion displaced manual output reading',
      );
      assert.equal(
        await item.getByRole('button', { name: '回到最新输出', exact: true }).count(),
        0,
      );
      await lateOutput.focus();
      await page.keyboard.press('End');
      await aggregate.locator('.tool-activity-viewport').first().focus();
      await page.keyboard.press('End');
      await stage('native-execute-model-late-latest-output');
    }
    await page.waitForFunction(
      ({ index, title }) =>
        document
          .querySelectorAll('.tool-activity-steps > .shell-activity')
          [index]?.querySelector('.tool-activity-title')?.textContent === title,
      { index, title: entry.title },
    );
    const expanded = await item
      .locator(':scope > .tool-activity-summary')
      .getAttribute('aria-expanded');
    await stage(`native-${entry.kind}-receipt`);
    const settledNode = await item.elementHandle();
    assert.ok(settledNode);
    const handoff = await page.evaluate(
      ({ before, current }) => ({
        sameNode: before === current,
        beforeConnected: before.isConnected,
        className: current.className,
        title: current.querySelector('.tool-activity-title')?.textContent,
        expanded: current.querySelector('.tool-activity-summary')?.getAttribute('aria-expanded'),
        card: !!current.querySelector('.shell-output'),
        outerScrollTop: current.closest('.tool-activity-viewport')?.scrollTop,
      }),
      { before: liveNode, current: settledNode },
    );
    await Bun.write(
      path.join(artifact, `${label}-native-${entry.kind}-handoff.json`),
      JSON.stringify(
        { pending, handoff, samples: await page.evaluate(() => window.liveAggregationSamples) },
        null,
        2,
      ),
    );
    assert.ok(
      pending.sameNode && pending.expanded === 'true' && pending.card,
      `Native ${entry.kind} replaced live Shell with original tool reader while metadata was pending: ${JSON.stringify(pending)}`,
    );
    assert.ok(
      !/"(?:ref|execution|accepted)"\s*:/.test(pending.cardText),
      `Native ${entry.kind} leaked receipt JSON while metadata was pending`,
    );
    if (entry.kind === 'execute-live')
      assert.equal(
        pending.command,
        expected.command,
        'live Shell lost command while receipt metadata was pending',
      );
    if (entry.kind === 'execute-live') {
      assert.equal(
        pending.outerScrollTop,
        commandReadingOffset,
        'receipt pending displaced command reading',
      );
      assert.equal(
        handoff.outerScrollTop,
        commandReadingOffset,
        'receipt completion displaced command reading',
      );
    }
    assert.equal(
      expanded,
      'true',
      `Native ${entry.kind} lost live Shell disclosure at receipt handoff`,
    );
    const command = item.locator('.shell-command-text');
    if (expected.command) {
      await page.waitForFunction(
        ({ index, text }) =>
          document
            .querySelectorAll('.tool-activity-steps > .shell-activity')
            [index]?.querySelector('.shell-command-text')?.textContent === text,
        { index, text: expected.command },
      );
      assert.equal(
        await command.textContent(),
        expected.command,
        `Native ${entry.kind} command paging lost bytes`,
      );
    } else
      assert.equal(
        await command.count(),
        0,
        `Native ${entry.kind} invented a command from shellId`,
      );
    const result = item.locator('.shell-result');
    const footer = (await result.count()) ? ((await result.textContent()) ?? '') : '';
    if (entry.footer) assert.match(footer, entry.footer, `Native ${entry.kind} result differs`);
    else
      assert.equal(
        footer,
        '',
        `Native ${entry.kind} invented execution result after approval failure`,
      );
    assert.equal(
      await item.locator('.shell-result-icon').count(),
      entry.success ? 1 : 0,
      `Native ${entry.kind} promoted Tool acceptance to Job success`,
    );
    const output = (await item.locator('.shell-console-output').textContent()) ?? '';
    if (entry.kind === 'read')
      assert.equal(
        output,
        'Native read 原输出\n第二行 👩\nNative stderr\n',
        'Native read output order/content differs',
      );
    if (entry.kind === 'execute-failed') {
      assert.equal(
        await item.locator(':scope > .tool-activity-summary').getAttribute('data-status'),
        null,
      );
      assert.ok(
        output.includes('NATIVE_REAL_FAILURE_REASON'),
        'Native actual failure reason hidden',
      );
    }
    if (entry.kind === 'execute-unknown')
      assert.ok(output.includes('NATIVE_OUTCOME_UNKNOWN_REASON'), 'Native unknown reason hidden');
    if (entry.kind === 'execute-rejected')
      assert.equal(
        output.split('NATIVE_APPROVAL_REJECTION_REASON').length - 1,
        1,
        'Native rejection reason must appear exactly once',
      );
    await stage(`native-${entry.kind}-verified`);
    verified.push({
      livePhases,
      liveCommandGeometry,
      kind: entry.kind,
      pending,
      handoff,
      expanded,
      title: entry.title,
      footer,
      output,
      commandLength: expected.command?.length ?? 0,
      commandBytes: new TextEncoder().encode(expected.command ?? '').length,
      commandSource:
        entry.kind === 'execute-large'
          ? 'exact Tool input with omitted Model calls; ordinary parentExecutionId null'
          : expected.command
            ? 'complete original Model tool call'
            : 'no command proof',
    });
    await item.locator(':scope > .tool-activity-summary').click();
    await page.waitForTimeout(280);
    if (entry.kind === 'execute-live') {
      priorNativeSamples.push(...(await page.evaluate(() => window.liveAggregationSamples)));
      priorNativeRequests.push(
        ...(await page.evaluate(() =>
          window.liveAggregationFixture.requests.filter(
            (request) => request.method === 'toolMessages.list',
          ),
        )),
      );
      await page.goto(`${server.url}?cold-shell=execute-live`);
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
      const coldProcess = page.locator('.agent-turn-summary').first();
      await coldProcess.waitFor();
      if ((await coldProcess.getAttribute('aria-expanded')) === 'false') await coldProcess.click();
      const coldAggregate = page.locator('.conversation:visible .tool-activity-aggregate').first();
      await coldAggregate.waitFor();
      if (
        (await coldAggregate
          .locator(':scope > .tool-activity-summary')
          .getAttribute('aria-expanded')) === 'false'
      )
        await coldAggregate.locator(':scope > .tool-activity-summary').click();
      const coldItem = coldAggregate.locator('.shell-activity').first();
      await coldItem.waitFor();
      if (
        (await coldItem
          .locator(':scope > .tool-activity-summary')
          .getAttribute('aria-expanded')) === 'false'
      )
        await coldItem.locator(':scope > .tool-activity-summary').click();
      await page.waitForFunction(
        (command) => document.querySelector('.shell-command-text')?.textContent === command,
        expected.command,
      );
      await stage('native-execute-live-cold-command-start');
      const coldCommandGeometry = await commandPreviewGeometry(coldItem);
      await stage('native-execute-live-cold-reopened');
      const coldState = await coldItem.evaluate((node) => ({
        title: node.querySelector('.tool-activity-title')?.textContent,
        command: node.querySelector('.shell-command-text')?.textContent,
        output: node.querySelector('.shell-console-output')?.textContent,
        footer: node.querySelector('.shell-result')?.textContent,
        successChecks: node.querySelectorAll('.shell-result-icon').length,
        expanded: node.querySelector('.tool-activity-summary')?.getAttribute('aria-expanded'),
      }));
      const coldRequests = await page.evaluate(() =>
        window.liveAggregationFixture.requests.filter(
          (request) => request.method === 'toolMessages.list',
        ),
      );
      assert.equal(
        coldState.command,
        expected.command,
        'cold completed session failed to restore command',
      );
      assert.equal(coldState.title, '已运行');
      assert.match(coldState.footer ?? '', /^成功$/);
      assert.equal(coldState.successChecks, 1);
      assert.ok(
        coldRequests.every((request) => !request.executionIds?.length),
        'cold completed session relied on a live View Tool',
      );
      coldVerification = {
        commandGeometry: coldCommandGeometry,
        state: coldState,
        requests: coldRequests,
        metadataPages: await page.evaluate(() =>
          window.liveAggregationFixture.nativeShellMetadataPages(),
        ),
      };
    }
  }
  const permissionTrigger = page.locator('.composer [data-permission-trigger]');
  await defaultIcon(
    'permission trigger',
    permissionTrigger.locator(':scope > svg[data-icon="inline-start"]'),
    permissionTrigger,
    { height: 28 },
  );
  await defaultIcon(
    'permission disclosure',
    permissionTrigger.locator(':scope > svg[data-icon="inline-end"]'),
    permissionTrigger,
    { height: 28 },
  );
  await permissionTrigger.click();
  const permissionMenu = page.getByRole('menu');
  await permissionMenu.waitFor();
  const modes = permissionMenu.locator('[role="menuitemradio"]');
  assert.equal(await modes.count(), 3);
  for (let index = 0; index < 3; index++)
    await defaultIcon(
      `permission menu ${index}`,
      modes.nth(index).locator(':scope > svg'),
      modes.nth(index),
      { minHeight: 28 },
    );
  await stage('icons-permission-menu');
  await page.keyboard.press('Escape');
  await permissionMenu.waitFor({ state: 'hidden' });
  const requests = [
    ...priorNativeRequests,
    ...(await page.evaluate(() =>
      window.liveAggregationFixture.requests.filter(
        (request) => request.method === 'toolMessages.list',
      ),
    )),
  ];
  if (cases.some((entry) => entry.kind === 'execute-live'))
    assert.ok(
      requests.some(
        (request) =>
          (request.commandOffsets?.['native-execution:native-shell-execute-live'] ?? 0) > 0,
      ),
      'live original command did not cross real Main reader paging boundary',
    );
  if (cases.some((entry) => entry.kind === 'execute'))
    assert.ok(
      requests.some(
        (request) =>
          request.method === 'toolMessages.list' &&
          (request.commandOffsets?.['receipt-native-shell-execute'] ?? 0) > 0,
      ),
      'Native command did not cross actual Main paging boundary',
    );
  if (cases.some((entry) => entry.kind === 'execute-large'))
    assert.ok(
      requests.some(
        (request) =>
          request.method === 'toolMessages.list' &&
          (request.commandOffsets?.['receipt-native-shell-execute-large'] ?? 0) > 0,
      ),
      'large Native command did not page from exact Tool input',
    );
  const samples = [
    ...priorNativeSamples,
    ...(await page.evaluate(() => window.liveAggregationSamples)),
  ];
  await cdp.send('Page.stopScreencast');
  report.cases.push({
    theme,
    width,
    errors,
    screenshotFrames: sample.screenshotFrames,
    samples,
    verification: { verified, requests, coldVerification, iconChecks },
  });
  await Bun.write(path.join(artifact, 'report.json'), JSON.stringify(report, null, 2));
  assert.deepEqual(errors, [], 'Native Shell page errors');
  assert.ok(
    samples.every(
      (sample) => !sample.overflow && !sample.conversationOverflow && !sample.nestedButtons,
    ),
    'Native Shell overflow or nested button',
  );
  for (const checkedKind of ['execute-live', 'execute-model-late'] as const) {
    if (!cases.some((entry) => entry.kind === checkedKind)) continue;
    const expectedLength: number = verified.find(
      (entry) => entry.kind === checkedKind,
    )!.commandLength;
    for (const sample of samples) {
      if (
        checkedKind === 'execute-model-late' &&
        ![
          'native-execute-model-late-authoritative-first-read',
          'native-execute-model-late-manual-reading',
          'native-execute-model-late-model-complete',
          'native-execute-model-late-after-complete',
          'native-execute-model-late-latest-output',
        ].includes(sample.phase)
      )
        continue;
      if (
        !sample.phase.startsWith(`native-${checkedKind}-`) ||
        ['native-execute-live-live', 'native-execute-live-live-open'].includes(sample.phase)
      )
        continue;
      for (const shell of sample.shells.filter((shell) => shell.expanded)) {
        assert.equal(
          shell.commandLength,
          expectedLength,
          `live command briefly disappeared during ${sample.phase}/${sample.cause}`,
        );
        assert.ok(
          shell.headerBox && shell.headerBox[2]! > 40 && shell.headerBox[3]! > 0,
          `live command Header briefly vanished during ${sample.phase}/${sample.cause}`,
        );
      }
    }
  }
  console.log(
    JSON.stringify({
      nativeShell,
      theme,
      width,
      samples: samples.length,
      screenshotFrames: sample.screenshotFrames,
      verified: verified.map(({ kind, title, footer, commandLength }) => ({
        kind,
        title,
        footer,
        commandLength,
      })),
      errors,
    }),
  );
  await page.close();
}
