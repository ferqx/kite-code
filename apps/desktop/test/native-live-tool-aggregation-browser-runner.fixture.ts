import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { verifyDetails } from './native-aggregation-details.fixture';
import { verifyGroups } from './native-aggregation-groups.fixture';
import { verifyMotion } from './native-aggregation-motion.fixture';
import {
  artifact,
  browser,
  handoff,
  longGroup,
  nativeShell,
  report,
  type Sample,
  server,
  settingsModels,
  settingsNav,
  toolDetails,
  toolMotion,
  worktreeErrors,
} from './native-aggregation-session.fixture';
import { verifySettings } from './native-aggregation-settings.fixture';
import { verifyShell } from './native-aggregation-shell.fixture';

let handoffFailures = 0;
try {
  for (const { theme, width } of settingsNav || settingsModels
    ? [
        { theme: 'light' as const, width: 1100 },
        { theme: 'dark' as const, width: 1100 },
        { theme: 'light' as const, width: 550 },
        { theme: 'dark' as const, width: 550 },
      ]
    : handoff || longGroup || toolDetails || nativeShell || worktreeErrors || toolMotion
      ? [
          { theme: 'light' as const, width: 1280 },
          { theme: 'dark' as const, width: 780 },
        ]
      : [
          { theme: 'light' as const, width: 1280 },
          { theme: 'dark' as const, width: 780 },
          { theme: 'dark' as const, width: 390 },
        ]) {
    const page = await browser.newPage({
      viewport: { width, height: 1000 },
      colorScheme: theme,
      locale: 'zh-CN',
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const label = `${theme}-${width}`;
    const frames = path.join(artifact, `${label}-frames`);
    mkdirSync(frames);
    const cdp = await page.context().newCDPSession(page);
    let screenshotFrames = 0;
    cdp.on('Page.screencastFrame', (event) => {
      writeFileSync(
        path.join(frames, `${String(screenshotFrames++).padStart(4, '0')}.jpg`),
        Buffer.from(event.data, 'base64'),
      );
      void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 75, everyNthFrame: 1 });
    await page.addInitScript((toolMotion) => {
      if (toolMotion) return;
      const identities = new WeakMap<Element, number>();
      let next = 1,
        mutations = 0;
      const id = (node: Element) => {
        let value = identities.get(node);
        if (!value) {
          value = next++;
          identities.set(node, value);
        }
        return value;
      };
      window.liveAggregationSamples = [];
      window.liveAggregationPhase = 'boot';
      const sample = (cause: Sample['cause']) => {
        const conversation = [...document.querySelectorAll('.conversation')].find(
          (node) => node.getBoundingClientRect().height > 0,
        );
        const viewport = conversation?.querySelector<HTMLElement>('.conversation-viewport');
        const footer = [...document.querySelectorAll('.conversation-footer')]
          .find((node) => node.getBoundingClientRect().height > 0)
          ?.getBoundingClientRect();
        const activities = [...(conversation?.querySelectorAll('.tool-activity') ?? [])].filter(
          (node) => !node.parentElement?.closest('.tool-activity'),
        );
        window.liveAggregationSamples.push({
          phase: window.liveAggregationPhase,
          cause,
          time: performance.now(),
          activities: activities.map((node) => {
            const box = node.getBoundingClientRect();
            const title = node.querySelector('.tool-activity-title')?.getBoundingClientRect();
            const chevron = node.querySelector('.tool-activity-chevron')?.getBoundingClientRect();
            const status = node.querySelector(
              ':scope > .tool-activity-summary .tool-activity-state',
            );
            const boxOf = (element: Element | null) => {
              const rect = element?.getBoundingClientRect();
              return rect ? [rect.x, rect.y, rect.width, rect.height] : null;
            };
            const titleElement = node.querySelector('.tool-activity-title');
            const chevronElement = node.querySelector('.tool-activity-chevron');
            return {
              node: id(node),
              text:
                node.querySelector('.tool-activity-title')?.textContent ?? node.textContent ?? '',
              expanded:
                node.querySelector('.tool-activity-summary')?.getAttribute('aria-expanded') ?? null,
              box: [box.x, box.y, box.width, box.height],
              titleWidth: title?.width ?? 0,
              chevronBox: chevron ? [chevron.x, chevron.y, chevron.width, chevron.height] : null,
              titleNode: titleElement ? id(titleElement) : null,
              titleBox: boxOf(titleElement),
              statusNode: status ? id(status) : null,
              statusText: status?.textContent ?? '',
              statusBox: boxOf(status),
              chevronNode: chevronElement ? id(chevronElement) : null,
            };
          }),
          messages: [...(conversation?.querySelectorAll('.message') ?? [])].map((node) => {
            const rect = node.getBoundingClientRect();
            return {
              node: id(node),
              role: node.className,
              text: node.textContent?.slice(0, 240) ?? '',
              box: [rect.x, rect.y, rect.width, rect.height],
            };
          }),
          shells: [...(conversation?.querySelectorAll('.shell-activity') ?? [])].map((node) => {
            const viewport = node.querySelector<HTMLElement>('.shell-output-viewport');
            const header = node.querySelector('.shell-output-header')?.getBoundingClientRect();
            return {
              node: id(node),
              expanded:
                node.querySelector('.tool-activity-summary')?.getAttribute('aria-expanded') ===
                'true',
              commandLength: node.querySelector('.shell-command-text')?.textContent?.length ?? 0,
              viewportNode: viewport ? id(viewport) : null,
              scrollTop: viewport?.scrollTop ?? null,
              headerBox: header ? [header.x, header.y, header.width, header.height] : null,
            };
          }),
          selection: getSelection()?.toString() ?? '',
          outsideTools: [...(conversation?.querySelectorAll('.tool-activity-step') ?? [])].filter(
            (node) => !node.closest('.tool-activity-steps'),
          ).length,
          footer: footer ? [footer.x, footer.y, footer.width, footer.height] : null,
          scrollTop: viewport?.scrollTop ?? null,
          scrollHeight: viewport?.scrollHeight ?? null,
          width: innerWidth,
          overflow: document.documentElement.scrollWidth > innerWidth,
          conversationOverflow: !!viewport && viewport.scrollWidth > viewport.clientWidth + 1,
          raw: conversation?.textContent?.includes('PRIVATE_RAW_RECEIPT_SENTINEL') ?? false,
          steps: conversation?.querySelectorAll('.tool-activity-steps > *').length ?? 0,
          nestedButtons: conversation?.querySelectorAll('button button').length ?? 0,
          summaryExtras: activities.reduce(
            (count, node) =>
              count +
              node.querySelectorAll(
                ':scope > .tool-activity-summary :is(.tool-activity-state,.tool-activity-count,.tool-approval,.tool-step-status)',
              ).length,
            0,
          ),
          mutations,
          settings: document.querySelector('.desktop-settings-dialog')
            ? {
                models: [
                  ...document.querySelectorAll<HTMLButtonElement>(
                    '.desktop-settings-dialog [role="switch"][aria-label^="启用模型 "]',
                  ),
                ].map((node) => ({
                  label: node.getAttribute('aria-label'),
                  node: id(node),
                  checked: node.getAttribute('aria-checked') === 'true',
                  disabled: node.disabled,
                })),
                default: document.querySelector('[aria-label="默认模型"]')?.textContent ?? '',
                defaultControls: document.querySelectorAll(
                  '.desktop-settings-dialog :is(.settings-model-current,[aria-label="默认模型"],[aria-label="搜索默认模型"])',
                ).length,
                defaultBadges: [...document.querySelectorAll('.settings-model-option *')].filter(
                  (node) => node.textContent?.trim() === '默认',
                ).length,
                headerRefreshControls: [
                  ...document.querySelectorAll(
                    '.provider-model-settings :is(.settings-page-heading, .provider-directory-tools) button',
                  ),
                ].filter((node) =>
                  /刷新|重新读取/.test(node.getAttribute('aria-label') ?? node.textContent ?? ''),
                ).length,
                recoveryControls: [
                  ...document.querySelectorAll('.desktop-settings-dialog button'),
                ].filter((node) =>
                  /重新读取|查看结果/.test(
                    node.getAttribute('aria-label') ?? node.textContent ?? '',
                  ),
                ).length,
                errors: document.querySelectorAll('.desktop-settings-dialog [role="alert"]').length,
                readOnly:
                  document
                    .querySelector('.desktop-settings-dialog')
                    ?.textContent?.includes('当前配置不可修改') ?? false,
                busy: !!document.querySelector('.desktop-settings-dialog [aria-busy="true"]'),
                navigation: [...document.querySelectorAll('.native-settings-rail nav button')].map(
                  (node) => node.textContent ?? '',
                ),
                focus: {
                  tag: document.activeElement?.tagName ?? null,
                  label: document.activeElement?.getAttribute('aria-label') ?? null,
                  body: document.activeElement === document.body,
                  inModelList: !!document.activeElement?.closest('.connection-models-page'),
                },
              }
            : null,
        });
      };
      const tick = () => {
        sample('raf');
        setTimeout(() => sample('task'), 0);
        requestAnimationFrame(tick);
      };
      addEventListener('DOMContentLoaded', () =>
        new MutationObserver(() => {
          mutations++;
          sample('mutation');
        }).observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        }),
      );
      requestAnimationFrame(tick);
    }, toolMotion);
    await page.goto(
      `${server.url}${toolDetails ? '?island=tool-details' : toolMotion ? '?tool-motion' : ''}`,
    );
    if (!toolDetails) await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await page.waitForFunction(
      () =>
        !!document.querySelector('.conversation-viewport') &&
        !document.querySelector('.conversation-loading'),
    );
    const stage = async (name: string, perform?: () => void) => {
      await page.evaluate((phase) => {
        window.liveAggregationPhase = phase;
      }, name);
      if (perform) await page.evaluate(perform);
      await page.waitForTimeout(350);
      await page.screenshot({ path: path.join(artifact, `${label}-${name}.png`) });
    };
    if (toolMotion) {
      await verifyMotion({
        theme,
        width,
        page,
        errors,
        label,
        cdp,
        get screenshotFrames() {
          return screenshotFrames;
        },
        stage,
      });
      continue;
    }
    const commandPreviewGeometry = async (item: ReturnType<typeof page.locator>) => {
      const geometry = await item.locator('.shell-command-block').evaluate((node) => ({
        height: node.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(node).lineHeight),
        scrollHeight: node.scrollHeight,
      }));
      assert.equal(geometry.height, geometry.lineHeight * 2, 'long command occupies two lines');
      assert.ok(geometry.scrollHeight > geometry.height, 'long command tail is clipped');
      return geometry;
    };
    const iconChecks: unknown[] = [];
    const defaultIcon = async (
      name: string,
      icon: ReturnType<typeof page.locator>,
      control: ReturnType<typeof page.locator>,
      hit: { width?: number; height?: number; minHeight?: number },
    ) => {
      const graphic = await icon.evaluate((node) => ({
        width: getComputedStyle(node).width,
        height: getComputedStyle(node).height,
      }));
      const box = await control.boundingBox();
      assert.equal(graphic.width, '14px', `${name} SVG width differs`);
      assert.equal(graphic.height, '14px', `${name} SVG height differs`);
      assert.ok(box, `${name} control is not visible`);
      if (hit.width !== undefined) assert.equal(box.width, hit.width, `${name} hit width shrank`);
      if (hit.height !== undefined)
        assert.equal(box.height, hit.height, `${name} hit height shrank`);
      if (hit.minHeight !== undefined)
        assert.ok(box.height >= hit.minHeight, `${name} hit height shrank`);
      iconChecks.push({ name, graphic, control: box });
    };
    if (worktreeErrors) {
      await stage('worktree-before');
      await page.evaluate(() => window.liveAggregationFixture.worktreeErrors());
      const process = page.getByRole('button', { name: /展开本轮处理过程/ });
      await process.waitFor();
      await process.click();
      await stage('worktree-process-open');
      const groups = page.locator('.conversation:visible .tool-activity-aggregate');
      await page.waitForFunction(
        () => document.querySelectorAll('.tool-activity-aggregate').length === 7,
      );
      await stage('worktree-failures-collapsed');
      const expected = [
        { id: 'process', text: 'Git 进程启动失败' },
        { id: 'permission', text: 'Git 工作树权限拒绝（文件系统）' },
        { id: 'git', text: '退出码 128' },
        { id: 'policy', text: '当前权限策略未批准' },
        { id: 'legacy', text: '旧记录未提供失败分类' },
        { id: 'partial', text: '已发生部分变更' },
        { id: 'unknown', text: '变更结果仍未确认' },
      ];
      const verified: { id: string; text: string; rawOccurrences: number }[] = [];
      for (const [index, entry] of expected.entries()) {
        const group = groups.nth(index);
        await group.locator(':scope > .tool-activity-summary').click();
        const activity = group.locator('.tool-activity-steps > .tool-activity').first();
        const summary = activity.locator(':scope > .tool-activity-summary');
        await summary.waitFor();
        const title = await summary.locator('.tool-activity-title').innerText();
        assert.match(title, /^(?:工作树(?:操作|创建|移除)失败|Git 工作树)$/u);
        if (entry.id === 'process' || entry.id === 'git') {
          assert.match(title, /失败$/u, `${entry.id}: confirmed failure lost its row title`);
        }
        await stage(`worktree-${entry.id}-group-open`);
        if ((await summary.getAttribute('aria-expanded')) !== 'true') await summary.click();
        await page.waitForFunction(
          (needle) => document.body.textContent?.includes(needle),
          entry.text,
        );
        const text = await activity.innerText();
        assert.ok(
          text.includes(entry.text),
          `${entry.id}: classified failure missing from its own disclosure`,
        );
        const rawOccurrences = (text.match(new RegExp(`"key":"worktree-${entry.id}"`, 'g')) ?? [])
          .length;
        assert.equal(rawOccurrences, 1, `${entry.id}: original receipt repeated or missing`);
        if (entry.id === 'legacy')
          assert.ok(
            !/Git 进程启动失败|权限拒绝（文件系统）|退出码|权限策略未批准/.test(text),
            'legacy code acquired an invented cause',
          );
        if (entry.id === 'partial')
          assert.ok(text.includes('清理尚未确认'), 'partial cleanup was lost');
        if (entry.id === 'unknown' || entry.id === 'partial' || entry.id === 'policy')
          assert.ok(
            !text.includes('尚未开始工作树变更'),
            `${entry.id}: uncertain effects became not-started`,
          );
        assert.equal(
          await activity.getByRole('button', { name: /重试|重新执行|扩大权限/ }).count(),
          0,
        );
        verified.push({ id: entry.id, text, rawOccurrences });
        await stage(`worktree-${entry.id}-expanded`);
      }
      const firstDetail = await page.locator('.tool-detail').first().elementHandle();
      assert.ok(firstDetail);
      const viewport = page.locator('.conversation-viewport');
      const readingPosition = await viewport.evaluate((node) => {
        node.scrollTop = Math.min(90, node.scrollHeight - node.clientHeight);
        return node.scrollTop;
      });
      await stage('worktree-reading-position');
      await page.evaluate(() => window.liveAggregationFixture.refreshWorktreeErrors());
      await stage('worktree-refreshed');
      assert.ok(
        await firstDetail.evaluate((node) => node === document.querySelector('.tool-detail')),
        'ordinary refresh replaced its detail node',
      );
      assert.ok(
        Math.abs((await viewport.evaluate((node) => node.scrollTop)) - readingPosition) <= 1,
        'ordinary refresh moved the reading position',
      );
      await page.getByRole('button', { name: 'Session B', exact: true }).click();
      await stage('worktree-other-session');
      assert.equal(
        await page.locator('.conversation:visible .tool-detail').count(),
        0,
        'old failures leaked into the other Session',
      );
      await page.getByRole('button', { name: 'Session A', exact: true }).click();
      await stage('worktree-returned');
      await page.waitForFunction(() => document.body.textContent?.includes('Git 进程启动失败'));
      const requests = await page.evaluate(() => window.liveAggregationFixture.requests);
      assert.ok(
        !requests.some((request) =>
          [
            'submit',
            'caller.prepare',
            'caller.submit',
            'permission.mode',
            'permission.trust',
          ].includes(request.method),
        ),
        'reading failures issued a mutation',
      );
      const samples = await page.evaluate(() => window.liveAggregationSamples);
      assert.equal(errors.length, 0, errors.join('\n'));
      assert.ok(
        !samples.some((sample) => sample.overflow || sample.conversationOverflow),
        'failure details overflowed the page',
      );
      report.cases.push({
        theme,
        width,
        errors,
        screenshotFrames,
        samples,
        verification: {
          verified,
          readingPosition,
          requests: requests.map((request) => request.method),
        },
      });
      await Bun.write(path.join(artifact, 'report.json'), JSON.stringify(report, null, 2));
      console.log(JSON.stringify({ worktreeErrors, theme, width, screenshotFrames, errors }));
      await page.close();
      continue;
    }
    if (settingsNav || settingsModels) {
      await verifySettings({
        theme,
        width,
        page,
        errors,
        label,
        cdp,
        get screenshotFrames() {
          return screenshotFrames;
        },
        stage,
        iconChecks,
        defaultIcon,
      });
      continue;
    }
    if (nativeShell) {
      await verifyShell({
        theme,
        width,
        page,
        errors,
        label,
        cdp,
        get screenshotFrames() {
          return screenshotFrames;
        },
        stage,
        commandPreviewGeometry,
        iconChecks,
        defaultIcon,
      });
      continue;
    }
    if (toolDetails) {
      await verifyDetails({
        theme,
        width,
        page,
        errors,
        cdp,
        get screenshotFrames() {
          return screenshotFrames;
        },
        stage,
        commandPreviewGeometry,
        iconChecks,
        defaultIcon,
      });
      continue;
    }
    if (longGroup) {
      await verifyGroups({
        theme,
        width,
        page,
        errors,
        cdp,
        get screenshotFrames() {
          return screenshotFrames;
        },
        stage,
      });
      continue;
    }
    if (handoff) {
      await stage('handoff-first-tool', () => window.liveAggregationFixture.add(1));
      await stage('handoff-first-receipt', () => window.liveAggregationFixture.settle(1));
      await stage('handoff-first-metadata', () => window.liveAggregationFixture.flush());
      await page.evaluate(() => {
        const text = document.querySelector('.message.user .typeset-chat');
        if (text) {
          const range = document.createRange();
          range.selectNodeContents(text);
          getSelection()?.removeAllRanges();
          getSelection()?.addRange(range);
        }
      });
      await page.evaluate(async (withoutBody) => {
        window.liveAggregationPhase = 'handoff-empty-model';
        await window.liveAggregationFixture.model(
          'second-model',
          withoutBody ? 'empty-no-body' : 'empty',
        );
      }, theme === 'dark');
      await page.waitForTimeout(60);
      await page.screenshot({ path: path.join(artifact, `${label}-handoff-empty-model.png`) });
      await page.evaluate(async () => {
        window.liveAggregationPhase = 'handoff-view-before-history';
        window.liveAggregationFixture.holdHistory();
        await window.liveAggregationFixture.model('second-model', 'tool-only');
        window.liveAggregationFixture.add(2);
      });
      await page.waitForFunction(() => window.liveAggregationFixture.historyPending() > 0);
      await page.waitForTimeout(90);
      await page.screenshot({
        path: path.join(artifact, `${label}-handoff-view-before-history.png`),
      });
      await page.evaluate(() => {
        window.liveAggregationPhase = 'handoff-tool-only-history';
        window.liveAggregationFixture.releaseHistory();
      });
      await page.waitForTimeout(90);
      await page.screenshot({
        path: path.join(artifact, `${label}-handoff-tool-only-history.png`),
      });
      await page.evaluate(() => {
        window.liveAggregationPhase = 'handoff-second-receipt';
        window.liveAggregationFixture.settle(2);
      });
      await page.waitForFunction(() => window.liveAggregationFixture.pending() > 0);
      await page.evaluate(() => window.liveAggregationFixture.flush());
      await page.evaluate(async () => {
        window.liveAggregationPhase = 'handoff-body-preview-empty';
        await window.liveAggregationFixture.model('third-model', 'body-preview-empty');
      });
      await page.waitForTimeout(90);
      await page.screenshot({
        path: path.join(artifact, `${label}-handoff-body-preview-empty.png`),
      });
      await page.waitForFunction(() =>
        [...document.querySelectorAll('.message.assistant .typeset-chat')].some((node) =>
          node.textContent?.includes('接着核对下一组工具。'),
        ),
      );
      await page.evaluate(() => {
        window.liveAggregationPhase = 'handoff-body-readable';
      });
      // Observe the final readable state after the existing <=420ms reveal;
      // this test-only wait does not delay any production update or animation.
      await page.waitForTimeout(450);
      await page.screenshot({
        path: path.join(artifact, `${label}-handoff-body-readable.png`),
      });
      const samples = await page.evaluate(() => window.liveAggregationSamples);
      await cdp.send('Page.stopScreencast');
      report.cases.push({ theme, width, errors, screenshotFrames, samples });
      await Bun.write(path.join(artifact, 'report.json'), JSON.stringify(report, null, 2));
      const affected = samples.filter(
        (sample) =>
          [
            'handoff-empty-model',
            'handoff-view-before-history',
            'handoff-tool-only-history',
          ].includes(sample.phase) && sample.activities.length > 0,
      );
      const original = affected[0]!.activities[0]!.node;
      const failures = affected.filter(
        (sample) => sample.activities.length !== 1 || sample.activities[0]!.node !== original,
      );
      const first = affected[0]!;
      for (const sample of affected) {
        const activity = sample.activities[0]!;
        assert.equal(
          activity.titleNode,
          first.activities[0]!.titleNode,
          'handoff replaced action title node',
        );
        assert.equal(
          activity.chevronNode,
          first.activities[0]!.chevronNode,
          'handoff replaced disclosure arrow node',
        );
        assert.deepEqual(
          [0, 1, 3].map((index) => activity.titleBox?.[index]),
          [0, 1, 3].map((index) => first.activities[0]!.titleBox?.[index]),
          'handoff moved action title',
        );
        assert.equal(
          sample.selection,
          '检查连续混合工具的完整执行过程。',
          'handoff lost reader selection',
        );
        assert.equal(sample.scrollTop, first.scrollTop, 'handoff moved reading position');
        assert.deepEqual(sample.footer, first.footer, 'handoff moved input');
      }
      const bodyFrames = samples.filter((sample) =>
        ['handoff-body-preview-empty', 'handoff-body-readable'].includes(sample.phase),
      );
      assert.ok(
        bodyFrames.some((sample) =>
          sample.messages.some(
            (message) =>
              message.role.includes('assistant') && message.text.includes('接着核对下一组工具。'),
          ),
        ),
        'nonempty original Model body was hidden with its empty preview',
      );
      assert.ok(
        !bodyFrames.some((sample) =>
          sample.messages.some((message) => message.text.includes('完整回复读取失败')),
        ),
        'canonical Model body verification failed',
      );
      console.log(
        JSON.stringify({
          handoff,
          samples: samples.length,
          screenshotFrames,
          failures: failures.slice(0, 6).map((sample) => ({
            phase: sample.phase,
            cause: sample.cause,
            activities: sample.activities.map(({ node, text, box }) => ({ node, text, box })),
          })),
          errors,
        }),
      );
      assert.deepEqual(errors, [], 'model handoff page errors');
      handoffFailures += failures.length;
      await page.close();
      continue;
    }
    await stage('single-read', () => window.liveAggregationFixture.add(1));
    await page.waitForFunction(() => document.querySelectorAll('.tool-activity').length > 0);
    await stage('mixed-write', () => window.liveAggregationFixture.add(2));
    await stage('mixed-shell', () => window.liveAggregationFixture.add(3));
    await stage('mixed-mcp', () => window.liveAggregationFixture.add(4));
    await stage('mixed-agent', () => window.liveAggregationFixture.add(5));
    await stage('mixed-search', () => window.liveAggregationFixture.add(6));
    await stage('mixed-edit', () => window.liveAggregationFixture.add(7));
    await stage('receipt-no-view', () =>
      window.liveAggregationFixture.settle(1, 'succeeded', true),
    );
    await page.waitForFunction(() => window.liveAggregationFixture.pending() > 0);
    await stage('metadata-takeover', () => window.liveAggregationFixture.flush());
    const aggregate = page
      .locator('.conversation .tool-activity')
      .filter({ has: page.locator('.tool-activity-summary') })
      .first();
    await page.evaluate(() => {
      window.liveAggregationPhase = 'reader-expanding';
    });
    await aggregate.locator('.tool-activity-summary').first().click();
    await stage('reader-expanded');
    await stage('failed-receipt', () => window.liveAggregationFixture.settle(2, 'failed', true));
    await stage('failed-metadata', () => window.liveAggregationFixture.flush());
    await stage('cancelled-receipt', () =>
      window.liveAggregationFixture.settle(3, 'cancelled', true),
    );
    await stage('cancelled-metadata', () => window.liveAggregationFixture.flush());
    await stage('unknown-receipt', () =>
      window.liveAggregationFixture.settle(4, 'outcome_unknown', true),
    );
    await stage('unknown-metadata', () => window.liveAggregationFixture.flush());
    await page.evaluate(() => {
      window.liveAggregationPhase = 'reader-collapsing';
    });
    await aggregate.locator('.tool-activity-summary').first().click();
    await stage('reader-collapsed');
    for (const index of [5, 6, 7]) {
      await page.evaluate((index) => {
        window.liveAggregationPhase = `complete-${index}`;
        window.liveAggregationFixture.settle(index, 'succeeded', true);
      }, index);
      await page.waitForTimeout(160);
      await page.evaluate(() => window.liveAggregationFixture.flush());
      await page.waitForTimeout(100);
    }
    await stage('all-settled');
    await stage('run-completed', () => window.liveAggregationFixture.finish());
    const process = page.locator('.agent-turn-summary').first();
    if ((await process.getAttribute('aria-expanded')) === 'false') await process.click();
    await stage('completed-open-process');
    const beforeCache = await page.evaluate(
      () => window.liveAggregationSamples.at(-1)!.activities[0]?.node,
    );
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    await stage('other-session');
    await page.getByRole('button', { name: 'Session A', exact: true }).click();
    await stage('cached-return');
    const samples = await page.evaluate(() => window.liveAggregationSamples);
    await cdp.send('Page.stopScreencast');
    report.cases.push({ theme, width, errors, screenshotFrames, samples });
    await Bun.write(path.join(artifact, 'report.json'), JSON.stringify(report, null, 2));
    assert.deepEqual(errors, [], `${theme}: page errors`);
    const start = samples.findIndex(
      (sample) => sample.phase === 'single-read' && sample.activities.length > 0,
    );
    assert.ok(start >= 0, `${theme}: first tool never appeared`);
    const initial = samples[start]!;
    const active = samples
      .slice(start)
      .filter(
        (sample) =>
          !['run-completed', 'completed-open-process', 'other-session', 'cached-return'].includes(
            sample.phase,
          ),
      );
    for (const sample of active) {
      assert.equal(
        sample.activities.length,
        1,
        `${theme}/${sample.phase}: a tool escaped the aggregate`,
      );
      assert.equal(
        sample.activities[0]!.node,
        initial.activities[0]!.node,
        `${theme}/${sample.phase}: aggregate DOM replaced`,
      );
      assert.equal(sample.outsideTools, 0, `${theme}/${sample.phase}: standalone tool row`);
      assert.equal(sample.overflow, false, `${theme}/${sample.phase}: horizontal overflow`);
      const [x, , activityWidth] = sample.activities[0]!.box;
      assert.ok(
        activityWidth! > 0 && x! >= 0 && x! + activityWidth! <= sample.width,
        `${theme}/${sample.phase}: aggregate exceeds viewport`,
      );
      assert.ok(
        sample.activities[0]!.titleWidth >= 42,
        `${theme}/${sample.phase}: action caption became unreadable`,
      );
      const chevron = sample.activities[0]!.chevronBox;
      assert.ok(
        chevron &&
          chevron[2]! > 0 &&
          chevron[0]! >= x! &&
          chevron[0]! + chevron[2]! <= x! + activityWidth!,
        `${theme}/${sample.phase}: disclosure arrow was clipped`,
      );
      assert.deepEqual(sample.footer, initial.footer, `${theme}/${sample.phase}: input moved`);
    }
    const collapsedPhases = new Set([
      'mixed-write',
      'mixed-shell',
      'mixed-mcp',
      'mixed-agent',
      'mixed-search',
      'mixed-edit',
      'receipt-no-view',
      'metadata-takeover',
      'reader-collapsed',
      'all-settled',
    ]);
    const collapsedStart = active.find((sample) => sample.phase === 'reader-collapsed')!.time;
    for (const sample of active.filter(
      (sample) =>
        collapsedPhases.has(sample.phase) &&
        (sample.phase !== 'reader-collapsed' || sample.time - collapsedStart > 300),
    )) {
      assert.equal(sample.steps, 0, `${theme}/${sample.phase}: collapsed group displayed items`);
      assert.equal(sample.raw, false, `${theme}/${sample.phase}: collapsed raw record leaked`);
      // New actions may grow the caption; its position and row height stay stable.
      assert.deepEqual(
        [0, 1, 3].map((index) => sample.activities[0]!.box[index]),
        [0, 1, 3].map((index) => initial.activities[0]!.box[index]),
        `${theme}/${sample.phase}: collapsed aggregate moved`,
      );
      assert.equal(
        sample.scrollTop,
        initial.scrollTop,
        `${theme}/${sample.phase}: collapsed scroll moved`,
      );
    }
    const last = samples.at(-1)!;
    assert.equal(last.activities.length, 1, `${theme}: cache return has no aggregate`);
    assert.equal(last.activities[0]!.node, beforeCache, `${theme}: cached aggregate node replaced`);
    assert.ok(
      samples.some((sample) => sample.phase === 'reader-expanded' && sample.steps === 7),
      `${theme}: mixed items not displayed`,
    );
    assert.ok(
      samples.some(
        (sample) => sample.phase === 'unknown-metadata' && sample.activities.length === 1,
      ),
      `${theme}: unknown result not covered`,
    );
    console.log(
      JSON.stringify({
        theme,
        width,
        samples: samples.length,
        activeSamples: active.length,
        screenshotFrames,
        errors,
      }),
    );
    await page.close();
  }
  assert.equal(
    handoffFailures,
    0,
    'empty/tool-only Model split or replaced the original tool aggregate',
  );
  if (toolMotion) console.log(JSON.stringify({ toolMotionCases: report.cases.length }));
} finally {
  console.log(JSON.stringify({ artifact }));
  await browser.close();
  server.stop(true);
}
