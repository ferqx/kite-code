import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { IpcMainInvokeEvent } from 'electron';
import type { ElementHandle, Locator } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeBackgroundPage } from '../src/background-bridge';
import type { NativeReply, NativeRequest, NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage, nativeRootWithChild } from './native-root-page.fixture';

const [candidate, home, control, storeId, desktopPackage, electron, serviceEntry] =
  process.argv.slice(2) as [string, string, string, string, string, string, string];
const require = createRequire(desktopPackage);
const { _electron } = require('playwright') as typeof import('playwright');
const groupedChildren = [
  { name: '实现检查', prompt: 'GROUP_CHILD_A', callId: 'spawn-group-A' },
  { name: '界面检查', prompt: 'GROUP_CHILD_B', callId: 'spawn-group-B' },
  { name: '回归检查', prompt: 'GROUP_CHILD_C', callId: 'spawn-group-C' },
];
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
let servicePid: number | undefined;
let phase = 'launch',
  frameNumber = 0;
const frames: { file: string; phase: string; at: number }[] = [];
const historyFrameErrors: { phase: string; at: number; errors: string[] }[] = [];
const groupedWaitTitle = '等待 Agent';
const agentWaitTitles =
  /^(等待 Agent(?: 事件)?|等待子 Agent|正在等待(?: \d+ 个子 Agent|子 Agent 结果))$/;
type GroupedTimelineFrame = {
  expanded: boolean;
  waitTitles: string[];
  waitMounted: boolean;
  outsideWait: string[];
  completed: string[];
};
type GroupedCreationFrame = {
  groups: { names: string[]; expanded: string | null; waitTitles: string[] }[];
  standalone: string[];
  outsideWait: string[];
  sameGroup: boolean;
};
type AgentMailFrame = {
  copies: number;
  expanded: string | null;
  hasBody: boolean;
};
type HistoryWindow = Window & {
  __staticCreationButtons?: Record<string, Element>;
  __groupedWaitHeader?: Element;
  __finishGroupedTimelineObservation?: () => GroupedTimelineFrame[];
  __observeGroupedCreation?: (finish?: boolean) => GroupedCreationFrame[];
  __finishAgentMailArrival?: () => AgentMailFrame[];
};
type GroupedDirectoryHost = typeof globalThis & {
  __groupedDirectory?: {
    facts: () => { withheld: number; delivered: number };
    reveal: () => void;
  };
};
let frameTimer: ReturnType<typeof setInterval> | undefined;
let frameSaving: Promise<void> | undefined;
const frameDirectory = join(home, 'process-frames');
mkdirSync(frameDirectory, { recursive: true });
const log = (stage: string, facts = {}) => {
  phase = stage;
  console.log(JSON.stringify({ stage, ...facts }));
};

async function confirmFullPermission() {
  const deadline = Date.now() + 10000;
  for (;;) {
    const dialog = app!.windows().find((page) => page.url().endsWith('/global-dialog.html'));
    if (dialog) {
      await dialog
        .getByRole('alertdialog')
        .getByRole('button', { name: /^(Enable full access|启用完全访问)$/ })
        .click();
      return;
    }
    assert.ok(Date.now() < deadline, 'original global Full access dialog');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function close() {
  if (!app) return;
  clearInterval(frameTimer);
  await frameSaving;
  writeFileSync(join(frameDirectory, 'manifest.json'), JSON.stringify(frames));
  const owned = app,
    main = owned.process(),
    exit = new Promise<void>((resolve) => main.once('exit', () => resolve()));
  await owned.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  await owned.evaluate(({ app }) => app.quit());
  await exit;
  app = undefined;
  assert.equal(main.exitCode, 0, 'normal Electron quit');
  const pid = servicePid;
  if (pid !== undefined) {
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    console.log(JSON.stringify({ stage: 'collaboration_native_node_service_exited', pid }));
    servicePid = undefined;
  }
}
try {
  async function launch() {
    app = await _electron.launch({
      executablePath: electron,
      args: [join(candidate, 'app'), `--user-data-dir=${join(home, 'electron-data')}`],
      cwd: home,
      env: {
        HOME: home,
        PATH: '/usr/bin:/bin',
        LANG: 'C.UTF-8',
        ...loopbackModelEnvironment(new URL(control)),
      },
      timeout: 10000,
    });
    const page = await nativeRootPage(app, 10000);
    page.setDefaultTimeout(10000);
    frameTimer = setInterval(() => {
      if (frameSaving || frameNumber >= 500) return;
      const samplePhase = phase;
      const file = `${String(frameNumber++).padStart(4, '0')}-${samplePhase}.png`;
      frameSaving = page
        .evaluate((waitTitlePattern) => {
          const isWaitTitle = new RegExp(waitTitlePattern);
          const history = window as HistoryWindow;
          const issues = Object.entries(history.__staticCreationButtons ?? {}).flatMap(
            ([name, node]) => {
              const errors: string[] = [];
              const row = node.closest('.child-agent-creation-group');
              if (!node.isConnected || !row) errors.push(`${name}: original creation disconnected`);
              if (
                node.getAttribute('aria-label') !== `查看子 Agent 详情：${name}` ||
                row?.querySelector(':scope > button [data-slot="trace-description"]')
                  ?.textContent !== '已创建'
              )
                errors.push(`${name}: creation operation changed`);
              if (
                row?.classList.contains('is-running') ||
                row
                  ?.getAnimations({ subtree: true })
                  .some(
                    (animation) =>
                      animation instanceof CSSAnimation && /shimmer/.test(animation.animationName),
                  )
              )
                errors.push(`${name}: historical creation animates`);
              return errors;
            },
          );
          const grouped = history.__groupedWaitHeader?.closest('.child-agent-creation-group');
          const turn = grouped?.closest('.agent-turn');
          const external = [
            ...(turn?.querySelectorAll(
              '.tool-activity-title, .conversation-trace-trigger, .conversation-turn-notice',
            ) ?? []),
          ].filter(
            (node) => !grouped?.contains(node) && isWaitTitle.test(node.textContent?.trim() ?? ''),
          );
          for (const node of external)
            issues.push(`outside group wait: ${node.className} ${node.textContent?.trim()}`);
          return issues;
        }, agentWaitTitles.source)
        .then(async (errors) => {
          if (errors.length)
            historyFrameErrors.push({ phase: samplePhase, at: Date.now(), errors });
          await page.screenshot({ path: join(frameDirectory, file) });
        })
        .then(() => {
          frames.push({ file, phase: samplePhase, at: Date.now() });
        })
        .catch(() => {})
        .finally(() => {
          frameSaving = undefined;
        });
    }, 150);
    return page;
  }
  let page = await launch();
  const state = () =>
    page.evaluate(
      async () =>
        (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
    );
  async function until<T>(read: () => Promise<T>, predicate: (value: T) => boolean, label: string) {
    const end = Date.now() + 15000;
    for (;;) {
      const value = await read();
      if (predicate(value)) return value;
      assert.ok(Date.now() < end, label);
      await page.waitForTimeout(20);
    }
  }
  const creationButtons = new Map<string, ElementHandle<HTMLElement | SVGElement>>();
  const staticHistoryStages: { phase: string; cold: boolean; names: string[] }[] = [];
  async function assertCreationHistory(cold = false) {
    // These are the original completed parent Turn's operation records. Child
    // detail and later follow-up Turns have separate presentation ownership.
    const originalReply = page.locator('article[data-final-reply="true"]').filter({
      has: page.getByText('NATIVE_COLLAB_START_DONE_1', { exact: true }),
    });
    const originalTurn = page.locator('.agent-turn:not(.session-tab-child *)').filter({
      has: originalReply,
    });
    const summary = originalTurn.locator('button.agent-turn-summary');
    await summary.waitFor();
    if ((await summary.getAttribute('aria-expanded')) === 'false') await summary.click();
    const row = originalTurn.getByRole('article', { name: '已创建的子 Agent', exact: true });
    await row.waitFor();
    const header = row.getByRole('button', { name: 'CHILD_A、CHILD_B 已创建', exact: true });
    assert.equal(await header.locator('[data-slot="trace-description"]').innerText(), '已创建');
    assert.deepEqual(await header.locator('.tool-agent-name').allTextContents(), [
      'CHILD_A',
      'CHILD_B',
    ]);
    assert.equal(await row.evaluate((element) => element.classList.contains('is-running')), false);
    assert.equal(await row.getByRole('status').count(), 0);
    if ((await header.getAttribute('aria-expanded')) === 'false') await header.click();
    for (const name of ['CHILD_A', 'CHILD_B']) {
      const navigation = row
        .getByRole('article', { name: `${name} · 进行中`, exact: true })
        .getByRole('button', { name: `查看子 Agent 详情：${name}`, exact: true });
      await navigation.waitFor();
      assert.equal(await navigation.count(), 1);
      assert.equal(await navigation.getAttribute('aria-expanded'), null);
      const previous = creationButtons.get(name);
      if (previous && !cold)
        assert.equal(
          await navigation.evaluate((node, original) => node === original, previous),
          true,
          `${name} creation link survives child lifecycle`,
        );
      else {
        const node = await navigation.elementHandle();
        assert.ok(node);
        creationButtons.set(name, node);
        await node.evaluate((element, name) => {
          const target = window as HistoryWindow;
          target.__staticCreationButtons ??= {};
          target.__staticCreationButtons[name] = element;
        }, name);
      }
    }
    staticHistoryStages.push({ phase, cold, names: ['CHILD_A', 'CHILD_B'] });
  }
  async function assertGroupedTimeline(group: Locator, expected: string[]) {
    const entries = group
      .locator('.conversation-trace-steps')
      .first()
      .locator('article.child-agent-activity, .tool-activity-title');
    const readEntries = () =>
      entries.evaluateAll((rows) =>
        rows.map((row) => row.getAttribute('aria-label') ?? row.textContent?.trim() ?? ''),
      );
    await until(
      readEntries,
      (actual) => JSON.stringify(actual) === JSON.stringify(expected),
      `expected timeline order: ${expected.join(' / ')}`,
    );
    assert.deepEqual(await readEntries(), expected);
  }
  async function fitGroupedViewport() {
    // The isolated bundle's status diagnostics squeeze the real conversation viewport.
    await page.addStyleTag({
      content: `
        .conversation-footer .bottom-controls > p:not([class], [aria-label]):has(~ p[aria-label="当前会话后台状态"]),
        .conversation-footer .bottom-controls > p[aria-label="当前会话后台状态"] {
          display: none;
        }
      `,
    });
  }
  async function photographGrouped(turn: Locator, name: string) {
    await turn.evaluate(async (node) => {
      await new Promise(requestAnimationFrame);
      await Promise.allSettled(
        [...node.querySelectorAll('.collapsible-motion-reveal')].flatMap((part) =>
          part.getAnimations().map((animation) => animation.finished),
        ),
      );
    });
    await turn.scrollIntoViewIfNeeded();
    const visible = await turn.evaluate((node) => {
      const viewport = node.closest('.conversation-viewport')?.getBoundingClientRect();
      const turn = node.getBoundingClientRect();
      return !!viewport && turn.top >= viewport.top - 2 && turn.bottom <= viewport.bottom + 2;
    });
    assert.equal(visible, true, `${name} captures the whole grouped Turn inside the viewport`);
    await page.screenshot({ path: join(home, name) });
  }
  async function delayGroupedChildDirectory() {
    await app!.evaluate(
      ({ ipcMain }, names) => {
        type Handler = (event: IpcMainInvokeEvent, request: NativeRequest) => Promise<NativeReply>;
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
          ._invokeHandlers;
        const channel = 'kite:native:request';
        const actual = handlers.get(channel);
        if (!actual) throw Error('fixture_actual_ipc_handler_missing');
        let revealed = 0;
        let withheld = 0;
        let delivered = 0;
        let invalidate: (() => void) | undefined;
        (globalThis as GroupedDirectoryHost).__groupedDirectory = {
          facts: () => ({ withheld, delivered }),
          reveal() {
            if (!invalidate || revealed >= 2) throw Error('fixture_child_directory_not_observed');
            revealed++;
            invalidate();
          },
        };
        handlers.set(channel, async (event, request) => {
          const reply = await actual(event, request);
          if (!reply.ok) return reply;
          if (request.method === 'state' && revealed) {
            const value = reply.value as NativeState;
            if (value.selection?.session.id === 'collaboration')
              return {
                ...reply,
                value: {
                  ...value,
                  selectedEnvironmentRevision:
                    (value.selectedEnvironmentRevision ?? value.environmentRevision ?? 0) +
                    revealed,
                },
              };
          }
          if (request.method !== 'background.open' || request.surface !== 'environment')
            return reply;
          const page = reply.value as NativeBackgroundPage;
          if (page.kind !== 'background.page' || page.rootSessionId !== 'collaboration')
            return reply;
          const present = new Set(page.entries.map((item) => item.childSession?.title));
          if (!names.some((name) => present.has(name))) return reply;
          const allPresent = names.every((name) => present.has(name));
          if (revealed === 2) {
            if (allPresent) delivered = names.length;
            return reply;
          }
          if (!page.complete || page.startIndex !== 0)
            throw Error('fixture_directory_must_be_one_page');
          if (allPresent) withheld++;
          invalidate = () =>
            event.sender.send('kite:native:changed', {
              kind: 'changed',
              generation: request.generation,
            });
          const hiddenNames = new Set(names.slice(revealed));
          const entries = page.entries.filter(
            (item) => !hiddenNames.has(item.childSession?.title ?? ''),
          );
          if (revealed === 1 && present.has(names[0])) delivered = 1;
          // Keep the other live directory facts and their verified read scope.
          return {
            ...reply,
            value: { ...page, entries, nextIndex: entries.length, total: entries.length },
          };
        });
      },
      groupedChildren.map(({ name }) => name),
    );
  }
  async function observeGroupedCreation() {
    await page.evaluate((waitTitlePattern) => {
      const target = window as HistoryWindow;
      const isWaitTitle = new RegExp(waitTitlePattern);
      const samples: GroupedCreationFrame[] = [];
      let anchor: Element | undefined;
      let frame = 0;
      const observe = () => {
        const turn = document.querySelector(
          '.conversation-viewport .agent-turn[data-turn-status="running"]',
        );
        const groups = Array.from(turn?.querySelectorAll('.child-agent-creation-group') ?? []);
        const standalone = Array.from(turn?.querySelectorAll('article.tool-activity') ?? [])
          .filter((row) => !row.closest('.child-agent-creation-group'))
          .flatMap((row) => {
            const label = row.getAttribute('aria-label') ?? '';
            return row.classList.contains('child-agent-activity') ||
              label.startsWith('创建子 Agent')
              ? [label]
              : [];
          });
        const outsideWait = Array.from(
          turn?.querySelectorAll(
            '.tool-activity-title, .conversation-trace-trigger, .conversation-turn-notice',
          ) ?? [],
        ).flatMap((node) => {
          const title = node.textContent?.trim() ?? '';
          return !node.closest('.child-agent-creation-group') && isWaitTitle.test(title)
            ? [title]
            : [];
        });
        anchor ??= groups[0];
        if (groups.length || standalone.length || anchor) {
          const sample = {
            groups: groups.map((group) => {
              const header = group.querySelector(':scope > button');
              return {
                names: Array.from(header?.querySelectorAll('.tool-agent-name') ?? []).map(
                  (node) => node.textContent?.trim() ?? '',
                ),
                expanded: header?.getAttribute('aria-expanded') ?? null,
                waitTitles: Array.from(group.querySelectorAll('.tool-activity-title'))
                  .map((node) => node.textContent?.trim() ?? '')
                  .filter((title) => isWaitTitle.test(title)),
              };
            }),
            standalone,
            outsideWait,
            sameGroup: !!anchor && groups[0] === anchor,
          };
          if (JSON.stringify(sample) !== JSON.stringify(samples.at(-1))) samples.push(sample);
        }
        frame = requestAnimationFrame(observe);
      };
      observe();
      target.__observeGroupedCreation = (finish) => {
        if (finish) cancelAnimationFrame(frame);
        return samples;
      };
    }, agentWaitTitles.source);
  }
  async function photographReport(card: ReturnType<typeof page.locator>, name: string) {
    await card.evaluate(async (element) => {
      await new Promise(requestAnimationFrame);
      await Promise.allSettled(
        [...element.querySelectorAll('.collapsible-motion-reveal')].flatMap((part) =>
          part.getAnimations().map((animation) => animation.finished),
        ),
      );
    });
    // Scroll the complete row after the surrounding disclosure has its real height.
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(home, name) });
  }
  async function showApproval(id: string) {
    const card = page.getByRole('article', { name: `approval ${id}`, exact: true });
    await until(
      async () => {
        if (await card.isVisible()) return true;
        const next = page.getByRole('button', { name: '下一项审批', exact: true });
        if (await next.count()) await next.click();
        return false;
      },
      Boolean,
      `exact approval ${id} is visible in pager`,
    );
    return card;
  }
  async function select() {
    await page.locator('button.session-row').first().click();
    await page
      .getByText('历史已完整读取至固定高水位；当前执行事实仍须核实。', { exact: true })
      .waitFor();
    await until(
      state,
      (value) =>
        value.selection?.storeId === storeId &&
        value.selection.session.id === 'collaboration' &&
        !value.selection.viewLoading,
      'selected original root',
    );
    const pids = nativeServicePids(app!.process().pid!, electron, serviceEntry);
    assert.equal(pids.length, 1, 'exact embedded Electron Node Service');
    servicePid = pids[0]!;
    console.log(JSON.stringify({ stage: 'collaboration_native_node_service', pid: servicePid }));
  }
  async function mode(index: number, expected: string) {
    await page.locator('[data-permission-trigger]').click();
    await page.getByRole('menuitemradio').nth(index).click();
    if (expected === 'full') await confirmFullPermission();
    await until(
      state,
      (value) => value.selection?.permissions?.mode.mode === expected,
      `current root mode ${expected}`,
    );
  }
  async function send(content: string) {
    await selectNativeFixtureModel(page, 'fixed');
    await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).fill(content);
    const button = page.getByRole('button', { name: '发送明确的新轮次', exact: true });
    await until(() => button.isEnabled(), Boolean, 'ordinary send enabled');
    await button.click();
  }
  await select();
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await page
    .getByRole('checkbox', { name: '我已核对所显示的工作区与读取范围', exact: true })
    .check();
  await page.getByRole('button', { name: '信任所显示的范围', exact: true }).click();
  await page.getByText(/^工作区：w；信任状态：trusted；版本：/).waitFor();
  await mode(2, 'full');
  await send('NATIVE_COLLAB_START');
  await until(
    async () => (await (await fetch(`${control}/state`)).json()) as { held: string[] },
    (value) => ['CHILD_A', 'CHILD_B'].every((id) => value.held.includes(id)),
    'both child Models reached their owned hold',
  );
  const created = await until(
    state,
    (value) =>
      value.selection!.executions.filter((row) => !!row.childSessionId).length === 2 &&
      !value.selection!.runs.some((run) => run.isActive),
    'ordinary parent completed while both children live',
  );
  const carriers = created.selection!.executions.filter((row) => !!row.childSessionId);
  const spawnStore = new DatabaseSync(join(home, '.kite-code/unified-agent/default/core.db'), {
    readOnly: true,
  });
  const originalChildren = new Map<string, (typeof carriers)[number]>();
  try {
    const originalSpawn = spawnStore.prepare(
      "SELECT intent_json,call_id FROM execution WHERE id=? AND session_id='collaboration' AND origin_store_id=? AND adapter_id='task.spawn' AND state='succeeded'",
    );
    for (const child of carriers) {
      const saved = originalSpawn.get(child.parentExecutionId!, storeId)!;
      const input = JSON.parse(String(saved.intent_json)) as { prompt: string; taskName: string };
      assert.equal(input.taskName, input.prompt);
      assert.equal(saved.call_id, input.prompt === 'CHILD_A' ? 'spawn-0' : 'spawn-1');
      originalChildren.set(input.prompt, child);
    }
  } finally {
    spawnStore.close();
  }
  const a = originalChildren.get('CHILD_A'),
    b = originalChildren.get('CHILD_B');
  assert.ok(a && b);
  assert.notEqual(a.childSessionId, b.childSessionId);
  await assertCreationHistory();
  // Tighten within the same accepted children; no child or Run is rebuilt.
  await mode(1, 'auto');
  await fetch(`${control}/release`);
  await until(
    async () =>
      (await (await fetch(`${control}/state`)).json()) as {
        heldChecks: string[];
        titleCalls: number;
      },
    (value) => value.heldChecks.length === 2 && value.titleCalls === 1,
    'both real automatic checks and title model observed',
  );
  const showSummary = page.getByRole('button', { name: '显示会话摘要', exact: true });
  if (await showSummary.isVisible()) await showSummary.click();
  // Native group sections are labelled through aria-label rather than an inferred role.
  const group = page.locator('.background-execution-group[aria-label="子智能体"]');
  await until(
    () => group.locator('li[data-execution-id]').count(),
    (count) => count === 2,
    'exactly two ordinary children while checks run',
  );
  assert.equal(await group.locator('h3').textContent(), '子智能体');
  assert.deepEqual(
    (
      await group
        .locator('li[data-execution-id]')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-execution-id')))
    ).sort(),
    [a.id, b.id].sort(),
  );
  assert.equal((await state()).directory!.sessions.length, 1);
  assert.equal((await state()).selection!.session.title, '协作审批测试');
  await page.screenshot({ path: join(home, '00-two-children-checks-title.png') });
  log('two_children_with_checks_title', { childIds: [a.id, b.id], count: 2 });
  await page.getByRole('button', { name: '隐藏会话摘要', exact: true }).click();
  await fetch(`${control}/release-checks`);
  const pending = await until(
    state,
    (value) =>
      value.selection!.interactions.filter(
        (card) =>
          card.kind === 'approval' &&
          card.state === 'pending' &&
          [a.childSessionId, b.childSessionId].includes(card.sessionId),
      ).length === 2,
    'both original child actions require accurate human approval',
  );
  const oldA = pending.selection!.interactions.find(
    (card) => card.sessionId === a.childSessionId && card.state === 'pending',
  )!;
  const oldB = pending.selection!.interactions.find(
    (card) => card.sessionId === b.childSessionId && card.state === 'pending',
  )!;
  assert.notEqual(oldA.executionId, oldB.executionId);
  assert.equal(oldA.originStoreId, storeId);
  assert.equal(existsSync(join(home, 'workspace', 'child-a.txt')), false);
  assert.equal(existsSync(join(home, 'workspace', 'child-b.txt')), false);
  await page.screenshot({ path: join(home, '01-dual-child-pending.png') });
  log('dual_child_pending', { a: a.id, b: b.id, aRun: oldA.runId, bRun: oldB.runId });
  await showSummary.click();
  await page
    .locator(`li[data-execution-id="${a.id}"]`)
    .getByRole('button', { name: /^查看子 Agent 详情：/ })
    .click();
  await (await nativeRootWithChild(page))
    .locator('.session-tab-child')
    .getByText('等待你的批准', { exact: false })
    .first()
    .waitFor();
  await page.getByRole('button', { name: '浏览面板', exact: true }).click();
  const hideSummary = page.getByRole('button', { name: '隐藏会话摘要', exact: true });
  if (await hideSummary.isVisible()) await hideSummary.click();
  await group.waitFor({ state: 'hidden' });
  await (await showApproval(oldA.id))
    .getByRole('button', { name: '更多批准方式', exact: true })
    .click();
  const scope = (
    oldA.request as {
      options: { optionId: string; kind: string; presentation: { label: string } }[];
    }
  ).options.find((option) => option.kind === 'scope');
  assert.ok(scope, 'original child card offers a frozen scope');
  const sessionOption = page.getByRole('menuitem', {
    name: '允许后续运行此命令',
    exact: true,
  });
  await sessionOption.waitFor();
  await page.screenshot({ path: join(home, '02-child-session-approval-menu.png') });
  await sessionOption.click();
  log('first_A_answer_clicked');
  // The original Tool decision also authorizes its own uniquely bound Shell Job.
  // There must be no second human decision for the same accepted operation.
  await until(
    async () => (await (await fetch(`${control}/state`)).json()) as { parentReportHeld: boolean },
    (value) => value.parentReportHeld,
    'parent continuation is held after accepting the exact child result',
  );
  // Both approved shell commands must have settled before inspecting their
  // shared output: existence alone can observe the second command's truncate.
  assert.equal(
    readFileSync(join(home, 'workspace', 'child-a.txt'), 'utf8'),
    'A original approved\n',
  );
  assert.equal(existsSync(join(home, 'workspace', 'child-b.txt')), false);
  const firstResultCard = page.locator('article[data-agent-result-source]');
  const firstResultToggle = firstResultCard.getByRole('button', {
    name: 'CHILD_A Agent 已完成',
    exact: true,
  });
  await firstResultToggle.waitFor();
  const firstResultId = (await firstResultCard.getAttribute('data-agent-result-source'))!;
  assert.ok(firstResultId);
  await until(
    state,
    (value) => value.selection!.runs.some((run) => run.isActive),
    'held parent continuation is admitted in the original Native view',
  );
  assert.equal(await firstResultCard.getAttribute('aria-label'), 'CHILD_A Agent 已完成');
  assert.equal(await firstResultToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await firstResultCard.locator('.user-message-body').count(), 0);
  assert.equal(await firstResultCard.getByText('CHILD_A_DONE_1', { exact: true }).count(), 0);
  assert.equal(await firstResultCard.count(), 1);
  assert.equal(await page.getByText('NATIVE_COLLAB_START_DONE_2', { exact: true }).count(), 0);
  await assertCreationHistory();
  await page.screenshot({ path: join(home, '03a-child-result-parent-continuing.png') });
  await firstResultToggle.press('Enter');
  assert.equal(await firstResultToggle.getAttribute('aria-expanded'), 'true');
  await firstResultCard.getByText('CHILD_A_DONE_1', { exact: true }).waitFor();
  await firstResultCard.getByText('CHILD_A', { exact: true }).waitFor();
  assert.equal(await firstResultToggle.evaluate((node) => document.activeElement === node), true);
  const firstResultTime = await firstResultCard
    .locator('footer.agent-result-meta time')
    .getAttribute('datetime');
  assert.ok(firstResultTime);
  await firstResultCard.getByRole('button', { name: '复制子 Agent 报告', exact: true }).waitFor();
  await photographReport(firstResultCard, '03a-child-result-open.png');
  await firstResultCard.getByRole('button', { name: '打开子会话', exact: true }).click();
  await (await nativeRootWithChild(page)).getByText('CHILD_A_DONE_1', { exact: true }).waitFor();
  await page.getByRole('button', { name: '浏览面板', exact: true }).click();
  log('child_result_visible_before_parent_reply', {
    sourceId: firstResultId,
    childSessionId: a.childSessionId,
    executionId: a.id,
    childRunId: oldA.runId,
  });
  await fetch(`${control}/release-report`);
  await until(
    state,
    (value) =>
      value.selection!.executions.some((row) => row.id === a.id && row.status === 'succeeded') &&
      !value.selection!.runs.some((run) => run.isActive),
    'A settled and its result parent turn completed',
  );
  const approved = await state();
  await page.getByText('NATIVE_COLLAB_START_DONE_2', { exact: true }).waitFor();
  assert.equal(
    await page.evaluate((sourceId) => {
      const result = document.querySelector(`[data-agent-result-source="${sourceId}"]`)!;
      const replies = [...document.querySelectorAll('article[data-final-reply="true"]')];
      const initial = replies.find((reply) =>
        reply.textContent?.includes('NATIVE_COLLAB_START_DONE_1'),
      )!;
      const resumed = replies.find((reply) =>
        reply.textContent?.includes('NATIVE_COLLAB_START_DONE_2'),
      )!;
      return !!(
        initial.compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING &&
        result.compareDocumentPosition(resumed) & Node.DOCUMENT_POSITION_FOLLOWING
      );
    }, firstResultId),
    true,
  );
  for (const original of [oldA]) {
    const submitted = approved.interactionSubmissions.find(
      (entry) => entry.interaction.id === original.id,
    )!;
    assert.equal(submitted.interaction.sessionId, a.childSessionId);
    assert.deepEqual(submitted.intent.answer, {
      kind: 'approval',
      decision: 'approve',
      optionId: scope.optionId,
    });
    assert.equal(submitted.phase, 'accepted');
  }
  assert.equal(
    approved.selection!.interactions.find((card) => card.id === oldB.id)!.state,
    'pending',
  );
  assert.equal(
    approved.selection!.interactions.filter((card) => card.sessionId === a.childSessionId).length,
    0,
  );
  assert.equal(
    readFileSync(join(home, 'workspace', 'session-command.txt'), 'utf8'),
    'approved\napproved\n',
  );
  await assertCreationHistory();
  await showApproval(oldB.id);
  await page.screenshot({ path: join(home, '03-a-completed-b-pending.png') });
  log('same_command_child_scope', {
    sessionId: a.childSessionId,
    siblingSessionId: b.childSessionId,
    optionId: scope.optionId,
    effects: 2,
  });
  await fetch(`${control}/follow?agent=${encodeURIComponent(a.childSessionId!)}`);
  // Continue this work with new instructions while B retains its original work ownership.
  await send('Follow up: NATIVE_COLLAB_FOLLOW');
  await until(
    async () => (await (await fetch(`${control}/state`)).json()) as { held: string[] },
    (value) => value.held.includes('CHILD_A_FOLLOWUP'),
    'ordinary Auto Files has completed while its next original Model is held',
  );
  const followed = await state();
  const nextCarrier = followed.selection!.executions.find(
    (row) => row.childSessionId === a.childSessionId && row.id !== a.id,
  )!;
  assert.ok(nextCarrier);
  assert.equal(nextCarrier.childSessionId, a.childSessionId);
  assert.equal(nextCarrier.status, 'running');
  const followRun = (await (await fetch(`${control}/follow-run`)).json()) as {
    executionId: string;
    sessionId: string;
    runId: string;
    status: string;
  };
  assert.equal(followRun.executionId, nextCarrier.id);
  assert.equal(followRun.sessionId, a.childSessionId);
  assert.equal(followRun.status, 'running');
  const nextRun = followRun.runId;
  assert.ok(nextRun);
  assert.notEqual(nextRun, oldA.runId);
  assert.equal(
    followed.selection!.interactions.filter((card) => card.sessionId === a.childSessionId).length,
    0,
  );
  assert.equal(
    readFileSync(join(home, 'workspace', 'child-a-follow.txt'), 'utf8'),
    'A follow-up approved\n',
  );
  // Re-answering the old Shell card cannot replay or grant authority to the distinct Files operation.
  const lateA = await page.evaluate(
    async ({ id, revision }) => {
      try {
        return await window.kiteNative!.request({
          method: 'interaction.answer',
          generation: 1,
          interactionId: id,
          revision,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
      } catch (error) {
        return { code: (error as { code?: string }).code ?? (error as Error).message };
      }
    },
    { id: oldA.id, revision: oldA.revision },
  );
  assert.equal(
    readFileSync(join(home, 'workspace', 'child-a-follow.txt'), 'utf8'),
    'A follow-up approved\n',
  );
  assert.equal(
    (await state()).selection!.interactions.filter((card) => card.sessionId === a.childSessionId)
      .length,
    0,
  );
  const oldStop = await page.evaluate(async (executionId) => {
    const readId = 'completed-original-A';
    try {
      const opened = (await window.kiteNative!.request({
        method: 'background.open',
        generation: 1,
        readId,
      })) as { observationId: number };
      try {
        return await window.kiteNative!.request({
          method: 'background.stop',
          generation: 1,
          observationId: opened.observationId,
          executionId,
          commandId: 'stop-original-A-after-followup',
        });
      } catch (error) {
        return { code: (error as { code?: string }).code ?? (error as Error).message };
      }
    } finally {
      await window.kiteNative!.request({ method: 'background.close', generation: 1, readId });
    }
  }, a.id);
  assert.equal((oldStop as { code?: string }).code, 'background_stop_unavailable');
  const afterOldStop = await state();
  assert.equal(
    afterOldStop.selection!.interactions.filter((card) => card.sessionId === a.childSessionId)
      .length,
    0,
  );
  assert.equal(
    afterOldStop.selection!.executions.find((row) => row.id === nextCarrier.id)!.cancelRequestedAt,
    null,
  );
  assert.equal(
    afterOldStop.selection!.executions.find((row) => row.id === nextCarrier.id)!.status,
    'running',
  );
  await assertCreationHistory();
  log('same_session_followup_old_answer_isolated', {
    first: a.id,
    next: nextCarrier.id,
    oldRun: oldA.runId,
    newRun: nextRun,
    lateA,
    oldStop,
  });
  await fetch(`${control}/release`);
  assert.equal(
    readFileSync(join(home, 'workspace', 'child-a-follow.txt'), 'utf8'),
    'A follow-up approved\n',
  );
  assert.equal(existsSync(join(home, 'workspace', 'child-b.txt')), false);
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  const overview = page.getByRole('region', { name: '后台总览', exact: true });
  await overview.getByRole('button', { name: '打开后台总览', exact: true }).click();
  const bCard = overview.getByRole('article', { name: `后台执行 · ${b.id}`, exact: true });
  await bCard.waitFor();
  assert.equal(await bCard.getByRole('button', { name: /^停止后台执行/ }).count(), 0);
  await overview.getByRole('button', { name: '关闭后台总览', exact: true }).click();
  // The root Agent handles interruption of its exact child. The overview observes the original work.
  await send('Stop the original CHILD_B work');
  await until(
    state,
    (value) =>
      value.selection!.interactions.find((card) => card.id === oldB.id)?.state !== 'pending',
    'B original pending card revoked by exact stop',
  );
  const lateB = await page.evaluate(
    async ({ id, revision }) => {
      try {
        return await window.kiteNative!.request({
          method: 'interaction.answer',
          generation: 1,
          interactionId: id,
          revision,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
      } catch (error) {
        return { code: (error as { code?: string }).code ?? (error as Error).message };
      }
    },
    { id: oldB.id, revision: oldB.revision },
  );
  assert.equal(existsSync(join(home, 'workspace', 'child-b.txt')), false);
  await until(
    state,
    (value) =>
      value
        .selection!.executions.filter((row) => !!row.childSessionId)
        .every((row) => ['succeeded', 'failed', 'cancelled'].includes(row.status)) &&
      !value.selection!.runs.some((run) => run.isActive),
    'all exact child carriers and result turns settled',
  );
  const final = await state();
  assert.equal(final.selection!.executions.find((row) => row.id === b.id)!.status, 'cancelled');
  await assertCreationHistory();
  const originalCreations = page
    .locator('.agent-turn:not(.session-tab-child *)')
    .first()
    .locator('.child-agent-activity');
  await originalCreations.first().scrollIntoViewIfNeeded();
  await originalCreations.last().scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(home, '03e-static-creation-after-cancel.png') });
  const resultCards = page.locator('article[data-agent-result-source]');
  await until(
    () => resultCards.count(),
    (count) => count === 2,
    'second exact completion notice is displayed',
  );
  const nextResultCard = resultCards.last();
  await nextResultCard.waitFor();
  const resultMessages = [
    { id: firstResultId, executionId: a.id, content: 'CHILD_A_DONE_1' },
    {
      id: (await nextResultCard.getAttribute('data-agent-result-source'))!,
      executionId: nextCarrier.id,
      content: 'CHILD_A_FOLLOWUP_DONE_1',
    },
  ];
  assert.notEqual(resultMessages[0]!.id, resultMessages[1]!.id);
  assert.equal(await page.locator('article[data-agent-result-source]').count(), 2);
  for (const message of resultMessages) {
    const card = page.locator(`article[data-agent-result-source="${message.id}"]`);
    await card.waitFor();
    assert.equal(await card.count(), 1);
    const toggle = card.locator('.tool-activity-summary');
    if (message.id !== firstResultId) {
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      assert.equal(await card.getByText(message.content, { exact: true }).count(), 0);
      await toggle.click();
      await card.getByText('CHILD_A_FOLLOWUP', { exact: true }).waitFor();
    }
    assert.equal(await card.getByText(message.content, { exact: true }).isVisible(), true);
  }
  assert.equal(
    await page
      .locator(`article[data-agent-result-source="${firstResultId}"] footer.agent-result-meta time`)
      .getAttribute('datetime'),
    firstResultTime,
  );
  await photographReport(nextResultCard, '03b-child-result-followup.png');
  assert.equal(final.selection!.executions.find((row) => row.id === a.id)!.cancelRequestedAt, null);
  assert.equal(
    final.selection!.executions.find((row) => row.id === nextCarrier.id)!.cancelRequestedAt,
    null,
  );
  assert.notEqual(
    final.selection!.executions.find((row) => row.id === b.id)!.cancelRequestedAt,
    null,
  );
  await send('NATIVE_COLLAB_ACTIVE');
  await until(
    async () =>
      (await (await fetch(`${control}/state`)).json()) as {
        activeParentHeld: boolean;
        held: string[];
      },
    (value) => value.activeParentHeld && value.held.includes('CHILD_A_ACTIVE'),
    'parent original Turn and exact child both remain active',
  );
  const activeStarted = await until(
    state,
    (value) => {
      const run = value.selection!.runs.find((run) => run.isActive);
      return (
        !!run &&
        value.selection!.executions.some(
          (row) =>
            row.childSessionId === a.childSessionId &&
            row.id !== a.id &&
            row.id !== nextCarrier.id &&
            row.status === 'running' &&
            value.selection!.executions.some(
              (parent) => parent.id === row.parentExecutionId && parent.runId === run.id,
            ),
        )
      );
    },
    'the original active parent and exact running child are projected together',
  );
  const activeRun = activeStarted.selection!.runs.find((run) => run.isActive)!;
  const activeCarrier = activeStarted.selection!.executions.find(
    (row) =>
      row.childSessionId === a.childSessionId && row.id !== a.id && row.id !== nextCarrier.id,
  )!;
  assert.ok(activeRun);
  assert.ok(activeCarrier);
  assert.equal(
    activeStarted.selection!.executions.find((row) => row.id === activeCarrier.parentExecutionId)
      ?.runId,
    activeRun.id,
  );
  log('active_parent_and_child_running', {
    parentRunId: activeRun.id,
    executionId: activeCarrier.id,
  });
  await fetch(`${control}/release-active-parent`);
  const waitingNotice = page.getByText('正在等待 1 个子 Agent', { exact: true });
  await waitingNotice.waitFor();
  const waitingDraft = page.getByRole('textbox', { name: '当前会话私有草稿', exact: true });
  await waitingDraft.fill('等待期间保留的草稿');
  await waitingNotice.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(home, '03b-active-managed-wait.png') });
  await fetch(`${control}/release`);
  await until(
    state,
    (value) =>
      value.selection!.executions.find((row) => row.id === activeCarrier.id)?.status ===
      'succeeded',
    'child terminal result arrives before the original parent Turn ends',
  );
  await until(
    async () => (await (await fetch(`${control}/state`)).json()) as { activeResultHeld: boolean },
    (value) => value.activeResultHeld,
    'original parent reached its next Model after receiving the child result',
  );
  await waitingNotice.waitFor({ state: 'hidden' });
  assert.equal(
    await waitingDraft.evaluate((input) =>
      input instanceof HTMLTextAreaElement ? input.value : input.textContent,
    ),
    '等待期间保留的草稿',
  );
  await waitingDraft.fill('');
  const receivedActive = await until(
    async () =>
      (await (
        await fetch(`${control}/active-intake?execution=${encodeURIComponent(activeCarrier.id)}`)
      ).json()) as { sourceId: string; runId: string; isActive: number; mode: string } | null,
    (value) => value?.runId === activeRun.id && value.mode === 'active' && value.isActive === 1,
    'active intake keeps the exact original parent Run',
  );
  const activeSourceId = receivedActive!.sourceId;
  assert.equal(
    (await state()).selection!.runs.find((run) => run.id === activeRun.id)!.isActive,
    true,
  );
  const activeProcess = page.locator('.agent-turn[data-turn-status="running"]');
  const eventGroup = activeProcess
    .locator('button.conversation-trace-trigger')
    .filter({ hasText: /^等待 Agent 事件$/ });
  const eventReceipt = activeProcess.getByRole('article', {
    name: '等待 Agent 事件 · 成功',
    exact: true,
  });
  await until(
    async () => (await eventGroup.isVisible()) || (await eventReceipt.isVisible()),
    Boolean,
    'the running parent projects its wait_agent receipt',
  );
  const openGroup =
    (await eventGroup.isVisible()) && (await eventGroup.getAttribute('aria-expanded')) === 'false';
  if (openGroup) await eventGroup.click();
  await eventReceipt.waitFor();
  // A single omitted tool opens its result directly. Grouped tools have their
  // own disclosure inside the trace.
  const events = eventReceipt.locator('button.tool-activity-summary');
  const openEvent =
    (await events.isVisible()) && (await events.getAttribute('aria-expanded')) === 'false';
  if (openEvent) await events.click();
  await eventReceipt.getByText('所等待的子 Agent 工作已结束', { exact: true }).waitFor();
  assert.equal(
    await page.locator(`article[data-agent-result-source="${activeSourceId}"]`).count(),
    0,
  );
  assert.equal(await page.locator('article[data-agent-result-source]').count(), 2);
  if (openEvent) await events.click();
  await page.screenshot({ path: join(home, '03c-active-result-in-process.png') });
  // Event notifications carry lifecycle facts; the original process links to
  // the exact child carrier for its actual returned body. Keep the shared trace
  // open until navigation, since it can also contain the follow-up row.
  await activeProcess
    .getByRole('button', { name: '查看子 Agent 详情：CHILD_A', exact: true })
    .click();
  const activeChildPane = await nativeRootWithChild(page);
  await activeChildPane
    .locator('.session-tab-child')
    .getByText('CHILD_A_ACTIVE_DONE_1', { exact: true })
    .waitFor();
  await activeChildPane.screenshot({ path: join(home, '03ca-active-result-detail.png') });
  await page.getByRole('button', { name: '浏览面板', exact: true }).click();
  assert.equal(
    (await state()).selection!.runs.find((run) => run.id === activeRun.id)!.isActive,
    true,
  );
  assert.equal(await page.locator('article[data-agent-result-source]').count(), 2);
  log('active_result_received_without_bubble', {
    parentRunId: activeRun.id,
    executionId: activeCarrier.id,
    sourceId: activeSourceId,
  });
  await fetch(`${control}/release-active-result`);
  await until(
    state,
    (value) =>
      value.selection!.runs.find((run) => run.id === activeRun.id)?.status === 'completed' &&
      !value.selection!.runs.some((run) => run.isActive),
    'the original parent Turn completes without creating a report continuation',
  );
  await page.getByText('NATIVE_COLLAB_ACTIVE_DONE_1', { exact: true }).waitFor();
  assert.equal(await page.locator('article[data-agent-result-source]').count(), 2);
  await assertCreationHistory();
  await page.screenshot({ path: join(home, '03d-active-parent-completed.png') });

  const groupProvider = async () =>
    (await (await fetch(`${control}/state`)).json()) as {
      calls: number;
      held: string[];
      groupedParentRequests: number;
      groupedWaitHeld: boolean;
      groupedResultHeld: boolean;
      groupedReplyHeld: boolean;
    };
  const previousTurn = page.locator('.agent-turn').filter({
    has: page.getByText('NATIVE_COLLAB_ACTIVE_DONE_1', { exact: true }),
  });
  const previousProcess = previousTurn.locator('button.agent-turn-summary');
  if ((await previousProcess.getAttribute('aria-expanded')) === 'true')
    await previousProcess.click();
  await fitGroupedViewport();
  await delayGroupedChildDirectory();
  await observeGroupedCreation();
  const creationFrames = (finish = false) =>
    page.evaluate((finish) => (window as HistoryWindow).__observeGroupedCreation!(finish), finish);
  const creationDirectory = () =>
    app!.evaluate(() => (globalThis as GroupedDirectoryHost).__groupedDirectory!.facts());
  const revealCreationDirectory = () =>
    app!.evaluate(() => (globalThis as GroupedDirectoryHost).__groupedDirectory!.reveal());
  log('grouped_creation_submitted');
  await send('让三个子 Agent 分别检查实现、界面和回归');
  await until(
    groupProvider,
    (value) =>
      value.groupedWaitHeld && groupedChildren.every(({ prompt }) => value.held.includes(prompt)),
    'all three children reached their independent Model holds before the parent wait',
  );
  const acceptedGroup = await until(
    async () => {
      const selection = (await state()).selection!;
      const run = selection.runs.find((candidate) => candidate.isActive);
      const carriers = groupedChildren.map(({ callId }) => {
        const tool = selection.executions.find(
          (execution) => execution.runId === run?.id && execution.toolCallId === callId,
        );
        return selection.executions.find(
          (execution) => execution.childSessionId && execution.parentExecutionId === tool?.id,
        );
      });
      return { run, carriers };
    },
    (value) => !!value.run && value.carriers.every((carrier) => carrier?.status === 'running'),
    'the three exact grouped child dispatches are active in the same parent Run',
  );
  const groupedRunId = acceptedGroup.run!.id;
  const groupedIds = acceptedGroup.carriers.map((carrier) => carrier!.id);
  const groupedNames = groupedChildren.map(({ name }) => name).join('、');
  await until(
    creationDirectory,
    ({ withheld }) => withheld > 0,
    'the three real child directory entries are observed but withheld from the creation presentation',
  );
  await until(creationFrames, (entries) => entries.length > 0, 'the first creation row renders');
  const creationTurn = page
    .locator('.conversation-viewport .agent-turn[data-turn-status="running"]')
    .first();
  log('grouped_creation_without_directory_names');
  await photographGrouped(creationTurn, '05-creation-first-presentation.png');
  await revealCreationDirectory();
  await until(
    creationDirectory,
    ({ delivered }) => delivered === 1,
    'only the first child directory entry is delivered',
  );
  const partialCreationFrames = await until(
    creationFrames,
    (entries) => {
      const last = entries.at(-1);
      return (
        !!last &&
        (last.groups.some(({ names }) => names.includes('实现检查')) ||
          last.standalone.some((label) => label.includes('实现检查')))
      );
    },
    'the accepted first child name arrives before the other directory entry',
  );
  log('grouped_creation_partial_name', { frames: partialCreationFrames });
  await photographGrouped(creationTurn, '05-creation-first-name.png');
  assert.ok(
    partialCreationFrames.every(
      ({ groups, standalone, sameGroup }) =>
        groups.length === 1 && groups[0]?.expanded === 'false' && !standalone.length && sameGroup,
    ),
    'the first visible creation and the partial naming stage share one group without standalone rows',
  );
  const partiallyNamed = partialCreationFrames.at(-1)!.groups[0]!.names;
  assert.ok(partiallyNamed.includes('实现检查'));
  assert.ok(groupedChildren.slice(1).every(({ name }) => !partiallyNamed.includes(name)));
  const partiallyNamedGroup = creationTurn.locator('.child-agent-creation-group');
  await partiallyNamedGroup.locator(':scope > button').press('Enter');
  await fetch(`${control}/release-group-wait`);
  const groupWait = await until(
    async () =>
      (await state()).selection!.executions.find(
        (row) => row.runId === groupedRunId && row.toolCallId === 'group-parent-events',
      ),
    (row) =>
      !!row &&
      ['dispatching', 'running'].includes(row.status) &&
      row.authorization?.dispatched === true,
    'the bare parent wait dispatches before the other child names are delivered',
  );
  const earlyWait = partiallyNamedGroup.getByText(groupedWaitTitle, { exact: true });
  await earlyWait.waitFor();
  const earlyWaitElement = await earlyWait.locator('xpath=ancestor::article[1]').elementHandle();
  assert.equal(await creationTurn.getByText(agentWaitTitles).count(), 1);
  assert.equal((await creationDirectory()).delivered, 1);
  log('grouped_creation_wait_before_second_name');
  await photographGrouped(creationTurn, '05-creation-wait-before-second-name.png');
  await revealCreationDirectory();
  await until(
    creationDirectory,
    ({ delivered }) => delivered === groupedChildren.length,
    'all three real child directory entries are delivered',
  );
  function groupedDisclosure() {
    const header = page.getByRole('button', { name: `${groupedNames} 已创建`, exact: true });
    return { header, trace: page.locator('.child-agent-creation-group').filter({ has: header }) };
  }
  const { header: groupedHeader, trace: groupedTrace } = groupedDisclosure();
  const groupedTurn = page.locator('.agent-turn').filter({ has: groupedHeader });
  const startRows = groupedChildren.map(({ name }) => `${name} · 进行中`);
  const completedRows = [1, 2, 0].map((index) => `${groupedChildren[index]!.name} · 已完成`);
  const settledTimeline = [...startRows, groupedWaitTitle, ...completedRows];
  await groupedHeader.waitFor();
  await until(
    creationFrames,
    (entries) => entries.at(-1)?.groups[0]?.names.join('、') === groupedNames,
    'the first group displays the three verified child names',
  );
  const groupedCreationFrames = await creationFrames(true);
  log('grouped_creation_handoff_frames', { frames: groupedCreationFrames });
  assert.deepEqual(
    groupedCreationFrames.filter(
      ({ groups, standalone, sameGroup, outsideWait }) =>
        groups.length !== 1 ||
        standalone.length > 0 ||
        outsideWait.length > 0 ||
        !sameGroup ||
        groups[0]!.waitTitles.length > 1 ||
        groups[0]!.waitTitles.some((title) => title !== groupedWaitTitle),
    ),
    [],
    'the original group stays mounted with one concise wait title and no standalone rows',
  );
  assert.equal(await groupedHeader.getAttribute('aria-expanded'), 'true');
  assert.equal(await groupedHeader.evaluate((node) => document.activeElement === node), true);
  await assertGroupedTimeline(groupedTrace, [...startRows, groupedWaitTitle]);
  assert.equal(
    await groupedTrace
      .getByText(groupedWaitTitle, { exact: true })
      .locator('xpath=ancestor::article[1]')
      .evaluate((current, prior) => current === prior, earlyWaitElement),
    true,
    'the waiting row stays mounted when the remaining directory entries arrive',
  );
  await groupedHeader.evaluate((node) => {
    (window as HistoryWindow).__groupedWaitHeader = node;
  });
  log('grouped_created_named', { parentRunId: groupedRunId, dispatchIds: groupedIds });
  await photographGrouped(groupedTurn, '05a-grouped-all-created.png');
  assert.equal(await groupedTurn.getByText(agentWaitTitles).count(), 1);
  assert.equal(await (await groupProvider()).groupedParentRequests, 2);
  await waitingDraft.fill('分组等待期间的草稿');
  await groupedHeader.press('Space');
  assert.equal(await groupedHeader.getAttribute('aria-expanded'), 'false');
  await groupedTrace.getByText(groupedWaitTitle, { exact: true }).waitFor({ state: 'hidden' });
  await groupedHeader.press('Enter');
  await assertGroupedTimeline(groupedTrace, [...startRows, groupedWaitTitle]);
  assert.equal(await groupedHeader.evaluate((node) => document.activeElement === node), true);
  await groupedHeader.evaluate((header, waitTitlePattern) => {
    const target = window as HistoryWindow;
    const group = header.closest('.child-agent-creation-group')!;
    const turn = group.closest('.agent-turn')!;
    const isWaitTitle = new RegExp(waitTitlePattern);
    const waitTitles = () =>
      Array.from(group.querySelectorAll('.tool-activity-title')).filter((node) =>
        isWaitTitle.test(node.textContent?.trim() ?? ''),
      );
    const waitRow = waitTitles()[0]?.closest('article');
    const samples: GroupedTimelineFrame[] = [];
    let frame = 0;
    const observe = () => {
      const currentTitles = waitTitles();
      const sample = {
        expanded: header.isConnected && header.getAttribute('aria-expanded') === 'true',
        waitTitles: currentTitles.map((node) => node.textContent?.trim() ?? ''),
        waitMounted: !!waitRow && currentTitles[0]?.closest('article') === waitRow,
        outsideWait: [
          ...turn.querySelectorAll(
            '.tool-activity-title, .conversation-trace-trigger, .conversation-turn-notice',
          ),
        ].flatMap((node) => {
          const title = node.textContent?.trim() ?? '';
          return !group.contains(node) && isWaitTitle.test(title) ? [title] : [];
        }),
        completed: [...group.querySelectorAll('article.child-agent-activity')]
          .map((row) => row.getAttribute('aria-label') ?? '')
          .filter((label) => label.endsWith(' · 已完成')),
      };
      if (JSON.stringify(sample) !== JSON.stringify(samples.at(-1))) samples.push(sample);
      frame = requestAnimationFrame(observe);
    };
    observe();
    target.__finishGroupedTimelineObservation = () => {
      cancelAnimationFrame(frame);
      return samples;
    };
  }, agentWaitTitles.source);
  log('grouped_waiting_for_all');
  await photographGrouped(groupedTurn, '05c-grouped-waiting-for-three.png');
  const quietStarted = Date.now();
  await page.waitForTimeout(31_000);
  const quietMs = Date.now() - quietStarted;
  const quietWaits = (await state()).selection!.executions.filter(
    (row) => row.runId === groupedRunId && row.definitionId === 'task.events',
  );
  assert.deepEqual(
    quietWaits.map(({ id }) => id),
    [groupWait!.id],
  );
  assert.ok(['dispatching', 'running'].includes(quietWaits[0]!.status));
  assert.equal(await (await groupProvider()).groupedParentRequests, 2);
  await assertGroupedTimeline(groupedTrace, [...startRows, groupedWaitTitle]);
  log('grouped_quiet_wait_observed', {
    quietMs,
    focused: await groupedHeader.evaluate((node) => document.activeElement === node),
  });
  // Place the keyboard reader on the group before testing the completion updates.
  await groupedHeader.focus();
  const groupedCarrierStatuses = async () => {
    const executions = (await state()).selection!.executions;
    return groupedIds.map((id) => executions.find((row) => row.id === id)?.status);
  };
  assert.equal((await fetch(`${control}/release?task=GROUP_CHILD_B`)).ok, true);
  await assertGroupedTimeline(groupedTrace, [...startRows, groupedWaitTitle, completedRows[0]!]);
  assert.equal(await groupedTurn.getByText(agentWaitTitles).count(), 1);
  await until(
    groupedCarrierStatuses,
    ([a, b, c]) => a === 'running' && b === 'succeeded' && c === 'running',
    'the parent Session View confirms the first of the three exact completions',
  );
  const parentRequestsAfterFirstCompletion = (await groupProvider()).groupedParentRequests;
  assert.equal(parentRequestsAfterFirstCompletion, 2);
  assert.equal(await groupedHeader.getAttribute('aria-expanded'), 'true');
  const firstCompletionFocus = await groupedHeader.evaluate((node) => ({
    focused: document.activeElement === node,
    sameHeader: (window as HistoryWindow).__groupedWaitHeader === node,
    activeElement: document.activeElement?.outerHTML.split('>')[0],
  }));
  assert.ok(firstCompletionFocus.focused, JSON.stringify(firstCompletionFocus));
  assert.ok(await groupedHeader.boundingBox(), 'the grouped timeline remains visible while read');
  const firstCompletedRow = groupedTrace.getByRole('article', {
    name: completedRows[0],
    exact: true,
  });
  const firstCompletedElement = await firstCompletedRow.elementHandle();
  log('grouped_first_child_finished', { executionId: groupedIds[1] });
  await photographGrouped(groupedTurn, '05d-grouped-first-child-finished.png');
  assert.equal((await fetch(`${control}/release?task=GROUP_CHILD_C`)).ok, true);
  await assertGroupedTimeline(groupedTrace, [
    ...startRows,
    groupedWaitTitle,
    ...completedRows.slice(0, 2),
  ]);
  assert.equal(await groupedTurn.getByText(agentWaitTitles).count(), 1);
  await until(
    groupedCarrierStatuses,
    ([a, b, c]) => a === 'running' && b === 'succeeded' && c === 'succeeded',
    'the parent Session View confirms the second of the three exact completions',
  );
  const parentRequestsAfterSecondCompletion = (await groupProvider()).groupedParentRequests;
  assert.equal(parentRequestsAfterSecondCompletion, 2);
  log('grouped_second_child_finished', { executionId: groupedIds[2] });
  await photographGrouped(groupedTurn, '05da-grouped-second-child-finished.png');
  assert.equal((await fetch(`${control}/release?task=GROUP_CHILD_A`)).ok, true);
  await until(
    groupProvider,
    (value) => value.groupedResultHeld,
    'the next parent Model receives all three exact dispatch results',
  );
  await assertGroupedTimeline(groupedTrace, settledTimeline);
  assert.equal(await groupedHeader.getAttribute('aria-expanded'), 'true');
  assert.equal(await groupedHeader.evaluate((node) => document.activeElement === node), true);
  assert.equal(
    await firstCompletedRow.evaluate((current, prior) => current === prior, firstCompletedElement),
    true,
    'the first completion remains mounted as the wait receipt takes over',
  );
  assert.equal(await groupedTurn.getByText(agentWaitTitles).count(), 1);
  assert.equal(
    await waitingDraft.evaluate((input) =>
      input instanceof HTMLTextAreaElement ? input.value : input.textContent,
    ),
    '分组等待期间的草稿',
  );
  const groupedSources = await Promise.all(
    groupedIds.map(async (executionId) => {
      const intake = await until(
        async () =>
          (await (
            await fetch(`${control}/active-intake?execution=${encodeURIComponent(executionId)}`)
          ).json()) as { sourceId: string; runId: string; isActive: number; mode: string } | null,
        (value) => value?.runId === groupedRunId && value.mode === 'active' && value.isActive === 1,
        'each grouped report is accepted by its original active parent Run',
      );
      return { executionId, sourceId: intake!.sourceId };
    }),
  );
  assert.equal(
    await page.locator('article[data-agent-result-source]').count(),
    resultMessages.length,
  );
  log('grouped_all_children_finished', { executionId: groupedIds[0] });
  await photographGrouped(groupedTurn, '05e-grouped-all-children-finished.png');
  await waitingDraft.fill('');
  await fetch(`${control}/release-group-result`);
  await until(
    groupProvider,
    (value) => value.groupedReplyHeld,
    'parent reasoning is being streamed',
  );
  await groupedTurn
    .locator('.conversation-reasoning')
    .getByText('思考中', { exact: true })
    .waitFor();
  assert.equal(await groupedTrace.getByText('思考中', { exact: true }).count(), 0);
  log('grouped_parent_reasoning_outside_timeline');
  await photographGrouped(groupedTurn, '05f-grouped-parent-reasoning.png');
  const groupedFrames = await groupedHeader.evaluate(() =>
    (window as HistoryWindow).__finishGroupedTimelineObservation!(),
  );
  log('grouped_wait_handoff_frames', { frames: groupedFrames });
  assert.deepEqual(groupedFrames[0], {
    expanded: true,
    waitTitles: [groupedWaitTitle],
    waitMounted: true,
    outsideWait: [],
    completed: [],
  });
  assert.deepEqual(groupedFrames.at(-1), {
    expanded: true,
    waitTitles: [groupedWaitTitle],
    waitMounted: true,
    outsideWait: [],
    completed: completedRows,
  });
  for (const frame of groupedFrames) {
    assert.equal(frame.expanded, true);
    assert.equal(frame.waitMounted, true, 'the grouped wait keeps its row through the receipt');
    assert.deepEqual(frame.outsideWait, [], 'no duplicate wait appears outside the group');
    assert.deepEqual(frame.completed, completedRows.slice(0, frame.completed.length));
    assert.deepEqual(frame.waitTitles, [groupedWaitTitle]);
  }
  await fetch(`${control}/release-group-reply`);

  async function assertFinishedGroupedTurn(cold = false) {
    const { header, trace } = groupedDisclosure();
    const groupedReply = page.locator('article[data-final-reply="true"]').filter({
      has: page.getByText('已汇总实现检查、界面检查和回归检查。', { exact: true }),
    });
    const finishedGroupTurn = page.locator('.agent-turn').filter({ has: groupedReply });
    await groupedReply.waitFor();
    const process = finishedGroupTurn.locator('button.agent-turn-summary');
    if ((await process.getAttribute('aria-expanded')) === 'false') await process.click();
    await header.waitFor();
    if (cold) assert.equal(await header.getAttribute('aria-expanded'), 'false');
    if ((await header.getAttribute('aria-expanded')) === 'false') await header.click();
    await assertGroupedTimeline(trace, settledTimeline);
    await finishedGroupTurn
      .locator('.conversation-reasoning')
      .getByText('已思考', { exact: true })
      .waitFor();
    assert.equal(
      await trace.evaluate((group) => {
        const turn = group.closest('.agent-turn')!;
        const thought = turn.querySelector('.conversation-reasoning');
        const reply = turn.querySelector('article[data-final-reply="true"]');
        return !!(
          thought &&
          reply &&
          !group.contains(thought) &&
          group.compareDocumentPosition(thought) & Node.DOCUMENT_POSITION_FOLLOWING &&
          thought.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING
        );
      }),
      true,
      'parent reasoning and reply follow the entire child timeline as separate messages',
    );
    assert.equal(await finishedGroupTurn.getByText(agentWaitTitles).count(), 1);
  }
  await assertFinishedGroupedTurn();
  await until(
    state,
    (value) =>
      !value.selection!.runs.some((run) => run.isActive) &&
      value.selection!.runs.find((run) => run.id === groupedRunId)?.status === 'completed',
    'the grouped tools and final summary stay in the original parent Run',
  );
  const groupedRequestCount = (await groupProvider()).groupedParentRequests;
  assert.equal(groupedRequestCount, 3);
  await photographGrouped(groupedTurn, '05g-grouped-parent-completed.png');
  const groupedWaitResult = groupedTrace.getByRole('article', {
    name: `${groupedWaitTitle} · 成功`,
    exact: true,
  });
  await groupedWaitResult.locator('button.tool-activity-summary').click();
  await groupedWaitResult.getByText('所等待的子 Agent 工作已结束', { exact: true }).waitFor();
  await photographReport(groupedWaitResult, '05i-grouped-wait-receipt.png');
  await groupedWaitResult.locator('button.tool-activity-summary').click();
  await groupedTrace
    .getByRole('article', { name: '界面检查 · 已完成', exact: true })
    .getByRole('button', { name: '查看子 Agent 详情：界面检查', exact: true })
    .click();
  await (await nativeRootWithChild(page))
    .locator('.session-tab-child')
    .getByText('GROUP_CHILD_B_DONE_1', { exact: true })
    .waitFor();
  await page.getByRole('button', { name: '浏览面板', exact: true }).click();
  await groupedHeader.click();
  await groupedTrace.getByText(groupedWaitTitle, { exact: true }).waitFor({ state: 'hidden' });
  log('grouped_parent_completed', { parentRunId: groupedRunId, groupedRequestCount });

  const mailScenario = (await (await fetch(`${control}/mail-scenario`)).json()) as {
    prompt: string;
    sender: string;
    heading: string;
    strong: string;
    items: string[];
    closing: string;
    reply: string;
  };
  async function mailTheme() {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.locator('html[data-theme="dark"]').waitFor();
  }
  async function releaseMailStep(task: string) {
    assert.equal((await fetch(`${control}/release?task=${task}`)).ok, true);
  }
  function agentMail() {
    const card = page.locator('article[data-agent-message-id]');
    return {
      card,
      toggle: card.getByRole('button', { name: `${mailScenario.sender} Agent 来信`, exact: true }),
      details: card.locator('.agent-message-details'),
    };
  }
  async function assertCollapsedMail() {
    const mail = agentMail();
    await mail.toggle.waitFor();
    assert.equal(await mail.card.count(), 1);
    assert.equal(await mail.toggle.getAttribute('aria-expanded'), 'false');
    await mail.details.waitFor({ state: 'detached' });
    assert.equal(await mail.card.innerText(), `${mailScenario.sender} Agent 来信`);
    return mail;
  }
  async function readMail() {
    const { toggle, details } = await assertCollapsedMail();
    await toggle.press('Enter');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    await details.getByRole('heading', { name: mailScenario.heading, exact: true }).waitFor();
    assert.equal(await details.locator('strong').innerText(), mailScenario.strong);
    assert.deepEqual(
      (await details.getByRole('listitem').allTextContents()).map((item) => item.trim()),
      mailScenario.items,
    );
    assert.equal(await details.getByText(mailScenario.closing, { exact: true }).isVisible(), true);
    assert.equal(await toggle.evaluate((node) => document.activeElement === node), true);
  }
  async function assertMailOrder(replied: boolean) {
    const { card } = agentMail();
    const order = await card.evaluate(
      (note, { prompt, reply }) => {
        const timeline = note.closest('.conversation-viewport')!;
        const messages = [...timeline.querySelectorAll('article[data-message-id]')];
        const submitted = messages.find((node) => node.textContent?.trim().includes(prompt));
        const response = messages.find(
          (node) =>
            node.getAttribute('data-final-reply') === 'true' &&
            node.textContent?.trim().includes(reply),
        );
        return {
          afterPrompt: Boolean(
            submitted && submitted.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING,
          ),
          hasReply: Boolean(response),
          beforeReply: Boolean(
            response && note.compareDocumentPosition(response) & Node.DOCUMENT_POSITION_FOLLOWING,
          ),
          inOriginalProcess: Boolean(
            note.closest('.conversation-trace-process, .agent-turn-process-messages') &&
              note.closest('.agent-turn') &&
              (!response || note.closest('.agent-turn') === response.closest('.agent-turn')),
          ),
          withinTool: Boolean(
            note.closest('.conversation-trace-steps, .child-agent-creation-group'),
          ),
        };
      },
      { prompt: mailScenario.prompt, reply: mailScenario.reply },
    );
    assert.deepEqual(order, {
      afterPrompt: true,
      hasReply: replied,
      beforeReply: replied,
      inOriginalProcess: true,
      withinTool: false,
    });
  }
  async function revealFinishedMailProcess() {
    const reply = page
      .locator('article[data-final-reply="true"]')
      .filter({ has: page.getByText(mailScenario.reply, { exact: true }) });
    const process = page
      .locator('.agent-turn')
      .filter({ has: reply })
      .locator('button.agent-turn-summary');
    await process.waitFor();
    if ((await process.getAttribute('aria-expanded')) === 'false') await process.click();
  }
  await mailTheme();
  assert.equal(await agentMail().card.count(), 0);
  await send(mailScenario.prompt);
  await until(
    groupProvider,
    ({ held }) => held.includes('MAIL_CHILD_SEND'),
    'the actual child Model is ready to send its ordinary mail',
  );
  const waitingForMail = await until(
    state,
    (value) =>
      value.selection!.executions.some(
        (row) =>
          row.toolCallId === 'ordinary-mail-wait' &&
          ['dispatching', 'running'].includes(row.status) &&
          row.authorization?.dispatched === true,
      ),
    'the original parent wait is active before ordinary mail arrives',
  );
  const mailParentRunId = waitingForMail.selection!.runs.find((run) => run.isActive)!.id;
  const mailChild = waitingForMail.selection!.executions.find(
    (row) =>
      row.childSessionId &&
      waitingForMail.selection!.executions.some(
        (tool) =>
          tool.id === row.parentExecutionId &&
          tool.runId === mailParentRunId &&
          tool.toolCallId === 'spawn-ordinary-mail-sender',
      ),
  )!;
  assert.ok(mailChild.childSessionId);
  await page.evaluate(() => {
    const samples: AgentMailFrame[] = [];
    let frame = 0;
    const observe = () => {
      const cards = document.querySelectorAll('article[data-agent-message-id]');
      if (cards.length || samples.length) {
        const sample = {
          copies: cards.length,
          expanded: cards[0]?.querySelector('button')?.getAttribute('aria-expanded') ?? null,
          hasBody: !!cards[0]?.querySelector('.agent-message-details'),
        };
        if (JSON.stringify(sample) !== JSON.stringify(samples.at(-1))) samples.push(sample);
      }
      frame = requestAnimationFrame(observe);
    };
    observe();
    (window as HistoryWindow).__finishAgentMailArrival = () => {
      cancelAnimationFrame(frame);
      return samples;
    };
  });
  log('agent_mail_parent_waiting');
  await releaseMailStep('MAIL_CHILD_SEND');
  await until(
    groupProvider,
    ({ held }) => held.includes('MAIL_PARENT_AFTER_INTAKE') && held.includes('MAIL_CHILD_COMPLETE'),
    'the original active parent Model receives one exact ordinary mail before any child result',
  );
  const incomingMail = await assertCollapsedMail();
  const mailId = (await incomingMail.card.getAttribute('data-agent-message-id'))!;
  const mailMessageId = (await incomingMail.card.getAttribute('data-message-id'))!;
  assert.ok(mailId && mailMessageId);
  assert.equal(
    (await state()).selection!.runs.some((run) => run.id === mailParentRunId && run.isActive),
    true,
  );
  await assertMailOrder(false);
  const mailArrivalFrames = await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    return (window as HistoryWindow).__finishAgentMailArrival!();
  });
  log('agent_mail_collapsed_in_active_turn', { mailId, mailMessageId, frames: mailArrivalFrames });
  assert.deepEqual(mailArrivalFrames, [{ copies: 1, expanded: 'false', hasBody: false }]);
  await page.mouse.move(5, 5);
  const collapsedMailChevron = await incomingMail.toggle.evaluate((node) => ({
    opacity: getComputedStyle(node.querySelector('.tool-activity-chevron')!).opacity,
    hovered: node.matches(':hover'),
    focusVisible: node.matches(':focus-visible'),
  }));
  assert.deepEqual(collapsedMailChevron, { opacity: '0', hovered: false, focusVisible: false });
  await photographReport(incomingMail.card, '06a-agent-mail-collapsed.png');
  await readMail();
  log('agent_mail_markdown_expanded');
  await photographReport(incomingMail.card, '06b-agent-mail-expanded.png');
  await incomingMail.toggle.press('Space');
  await assertCollapsedMail();
  await releaseMailStep('MAIL_PARENT_AFTER_INTAKE');
  await until(
    state,
    (value) =>
      value.selection!.executions.some(
        (row) =>
          row.runId === mailParentRunId &&
          row.toolCallId === 'ordinary-mail-result-wait' &&
          ['dispatching', 'running'].includes(row.status) &&
          row.authorization?.dispatched === true,
      ),
    'the original parent waits for the separate child result after its ordinary mail',
  );
  await releaseMailStep('MAIL_CHILD_COMPLETE');
  await page.getByText(mailScenario.reply, { exact: true }).waitFor();
  await until(
    state,
    (value) =>
      !value.selection!.runs.some((run) => run.isActive) &&
      value.selection!.runs.some((run) => run.id === mailParentRunId && run.status === 'completed'),
    'the original mail receiver Run completes',
  );
  await revealFinishedMailProcess();
  await assertCollapsedMail();
  await assertMailOrder(true);
  log('agent_mail_followed_by_original_parent_reply');
  await photographReport(incomingMail.card, '06c-agent-mail-after-reply.png');
  const beforeCold = (await (await fetch(`${control}/state`)).json()) as { calls: number };
  await close();
  page = await launch();
  await select();
  const cold = await state();
  await until(
    () => page.locator('article[data-agent-result-source]').count(),
    (count) => count === resultMessages.length,
    'both accepted results survive cold history once',
  );
  for (const message of resultMessages) {
    const card = page.locator(`article[data-agent-result-source="${message.id}"]`);
    await card.waitFor();
    assert.equal(await card.count(), 1);
    const toggle = card.locator('.tool-activity-summary');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await card.getByText(message.content, { exact: true }).count(), 0);
    await toggle.click();
    assert.equal(await card.getByText(message.content, { exact: true }).isVisible(), true);
  }
  const coldFirstResult = page.locator(`article[data-agent-result-source="${firstResultId}"]`);
  assert.equal(
    await coldFirstResult.locator('footer.agent-result-meta time').getAttribute('datetime'),
    firstResultTime,
  );
  const coldTasks = cold.selection!.executions.filter(
    (row) =>
      row.childSessionId &&
      row.definitionId === a.definitionId &&
      cold.selection!.executions.some(
        (parent) =>
          parent.id === row.parentExecutionId &&
          ['task.spawn', 'task.follow_up'].includes(parent.definitionId ?? ''),
      ),
  );
  assert.deepEqual(
    coldTasks.map((row) => row.id).sort(),
    [a.id, b.id, nextCarrier.id, activeCarrier.id, ...groupedIds, mailChild.id].sort(),
  );
  assert.equal(
    await page.locator(`article[data-agent-result-source="${activeSourceId}"]`).count(),
    0,
  );
  assert.equal(existsSync(join(home, 'workspace', 'child-b.txt')), false);
  assert.equal(
    ((await (await fetch(`${control}/state`)).json()) as { calls: number }).calls,
    beforeCold.calls,
  );
  assert.equal(
    readFileSync(join(home, 'workspace', 'session-command.txt'), 'utf8'),
    'approved\napproved\n',
  );
  await assertCreationHistory(true);
  await page.screenshot({ path: join(home, '04-cold-reopened.png') });
  await fitGroupedViewport();
  await assertFinishedGroupedTurn(true);
  log('grouped_cold_same_history_without_replay');
  await photographGrouped(
    page.locator('.agent-turn').filter({ has: groupedDisclosure().header }),
    '05h-grouped-cold-reopened.png',
  );
  await mailTheme();
  await revealFinishedMailProcess();
  const coldMail = await assertCollapsedMail();
  assert.equal(await coldMail.card.getAttribute('data-agent-message-id'), mailId);
  assert.equal(await coldMail.card.getAttribute('data-message-id'), mailMessageId);
  await assertMailOrder(true);
  await photographReport(coldMail.card, '06d-agent-mail-cold-reopened.png');
  await readMail();
  await coldMail.toggle.press('Space');
  await assertCollapsedMail();
  assert.equal((await groupProvider()).calls, beforeCold.calls);
  log('agent_mail_cold_reopened_once', { mailId, mailMessageId });
  assert.equal(await (await groupProvider()).groupedParentRequests, groupedRequestCount);
  assert.equal(
    await page.locator('article[data-agent-result-source]').count(),
    resultMessages.length,
  );
  assert.deepEqual(
    historyFrameErrors,
    [],
    'original creation history stays static in continuous frames',
  );
  const report = {
    storeId,
    a: a.id,
    b: b.id,
    next: nextCarrier.id,
    agentId: a.childSessionId,
    oldRun: oldA.runId,
    nextRun,
    approvedShellToolId: oldA.executionId,
    approvedOptionId: scope.optionId,
    lateA,
    oldStop,
    lateB,
    calls: beforeCold.calls,
    coldZeroReplay: true,
    staticCreationHistory: true,
    staticHistoryStages,
    historyFrameErrors,
    resultMessages,
    active: { executionId: activeCarrier.id, parentRunId: activeRun.id, sourceId: activeSourceId },
    mail: {
      id: mailId,
      receivedMessageId: mailMessageId,
      parentRunId: mailParentRunId,
      childSessionId: mailChild.childSessionId,
      arrivalFrames: mailArrivalFrames,
      collapsedChevron: collapsedMailChevron,
    },
    grouped: {
      parentRunId: groupedRunId,
      parentRequests: groupedRequestCount,
      parentRequestsAtPartialCompletions: [
        parentRequestsAfterFirstCompletion,
        parentRequestsAfterSecondCompletion,
      ],
      quietMs,
      children: groupedSources,
      frames: groupedFrames,
      creationFrames: groupedCreationFrames,
    },
  };
  writeFileSync(join(home, 'collaboration-report.json'), JSON.stringify(report));
  log('six_tool_native_collaboration_complete', report);
  await close();
} catch (error) {
  console.error(error);
  if (app)
    try {
      const page = await nativeRootPage(app, 10000);
      console.error(
        JSON.stringify({
          stage: 'collaboration_failure_state',
          text: (await page.locator('body').innerText()).slice(-10000),
          state: await page.evaluate(
            async () => await window.kiteNative!.request({ method: 'state', generation: 1 }),
          ),
          presentation: await page.evaluate(() => {
            const target = window as typeof window & {
              __backgroundFacts?: unknown;
              __toolFacts?: unknown;
            };
            return {
              background: target.__backgroundFacts,
              tools: target.__toolFacts,
              turns: [...document.querySelectorAll('.agent-turn')].map((node) => node.outerHTML),
            };
          }),
        }),
      );
    } catch {}
  throw error;
} finally {
  await close();
}
