import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { Message, ModelOutputSnapshot } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act, useLayoutEffect } from 'react';
import type { NativeBridge, NativeRequest } from '../../src/native-bridge';
import { backgroundItem } from '../background-item.fixture';
import { promptValue } from '../native-page-dom.fixture';
import {
  childDecoration,
  createRoot,
  fixture,
  groupDecorations,
  until,
  useNativeEnvironment,
} from './native-session-navigation-dom/fixture';
import { registerTabsTests } from './native-session-navigation-dom/tabs.cases';

registerTabsTests();

test('Main readonly qualification keeps child EOF alive during ordinary metadata refresh while parent writes stay gated', async () => {
  const f = fixture();
  f.scopedEnvironment();
  try {
    await f.render();
    await f.click('Original');
    await f.open();
    await f.waitForText('Child prefix');
    f.hold();
    await f.update('Read qualified tail');
    for (let attempt = 0; attempt < 50 && !f.heldId(); attempt++)
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
    const readId = f.heldId();
    expect(readId).toBeDefined();
    const directoryReads = f.requests.filter(
      (request) => request.method === 'background.open',
    ).length;
    // A global refresh changes the raw metadata gate, but Main explicitly retains read authority.
    await f.refreshing(true);
    expect(f.requests.filter((request) => request.method === 'background.open')).toHaveLength(
      directoryReads,
    );
    expect(
      f.requests.some(
        (request) => request.method === 'background.child.close' && request.readId === readId,
      ),
    ).toBe(false);
    await f.release();
    await f.waitForText('Read qualified tail');
    expect(f.host.textContent).toContain('Read qualified tail');
    await f.click('关闭标签页：Live child');
    expect(
      f.host.querySelector<HTMLButtonElement>('button[aria-label="发送明确的新轮次"]')!.disabled,
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('explicit child close wins over a directory publication with a queued automatic-resume effect', async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const prior = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const item = backgroundItem(1, true);
  let observation = 0,
    directoryCloses = 0,
    childOpens = 0,
    closed = false;
  let open!: () => void;
  const bridge: NativeBridge = {
    watch: () => () => {},
    async request(request) {
      if (request.method === 'background.open')
        return {
          kind: 'background.page',
          viewGeneration: 1,
          viewSelection: 1,
          rootSessionId: 'root',
          storeId: 'store',
          readId: request.readId,
          observationId: ++observation,
          startIndex: 0,
          nextIndex: 1,
          total: 1,
          complete: true,
          entries: [item],
        };
      if (request.method === 'background.close') directoryCloses++;
      if (request.method === 'background.child.open') {
        childOpens++;
        throw Error('fixture_read_failed');
      }
      return null;
    },
  };
  function Harness({ revision }: { revision: number }) {
    const environment = useNativeEnvironment({
      bridge,
      generation: 1,
      selection: {
        viewGeneration: 1,
        viewSelection: 1,
        storeId: 'store',
        session: item.rootSession,
        runs: [],
        executions: [],
        interactions: [],
        interactionsAfterId: null,
        canReadModelOutput: false,
      },
      revision,
      unavailable: false,
      onChanged: async () => {},
    });
    open = () => environment.openChild('child');
    // This is the precise commit/effect interval in which a user can leave the child page.
    useLayoutEffect(() => {
      if (revision && directoryCloses >= 2 && environment.child && !closed) {
        closed = true;
        environment.closeChild();
      }
    });
    return <p>{environment.child?.sessionId ?? 'main'}</p>;
  }
  try {
    await act(async () => root.render(<Harness revision={0} />));
    await act(async () => open());
    expect(dom.window.document.getElementById('root')!.textContent).toBe('child');
    await act(async () => root.render(<Harness revision={1} />));
    expect(closed).toBe(true);
    expect(dom.window.document.getElementById('root')!.textContent).toBe('main');
    expect(childOpens).toBe(1);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    Object.assign(globalThis, prior);
  }
});

test('Native live tool observation failures stay silent outside explicit diagnostics', async () => {
  for (const diagnostics of [false, true]) {
    const f = fixture(true, false, '');
    f.runningParent();
    const source = backgroundItem(1, true).execution;
    f.executions([
      {
        ...source,
        id: 'live-write',
        kind: 'tool',
        runId: 'parent-run',
        definitionId: 'files.write',
        definitionVersion: '2',
        status: 'running',
        toolInput: { path: '/workspace/live.txt', content: 'Original live write' },
        result: null,
        cancelRequestedAt: null,
      },
    ]);
    try {
      await f.render(diagnostics);
      await f.click('Original');
      expect(f.host.querySelector('.agent-turn .tool-activity-summary')).not.toBeNull();
      expect(f.host.querySelector('.conversation-trace > button')).toBeNull();
      await f.refreshing(true);
      const toolObservationNotices = () =>
        Array.from(f.host.querySelectorAll('.agent-turn p[role="status"]')).filter(
          (node) => node.textContent === '上次确认状态',
        );
      expect(toolObservationNotices()).toHaveLength(diagnostics ? 1 : 0);
      f.executions([
        {
          ...source,
          id: 'live-write',
          kind: 'tool',
          runId: 'parent-run',
          definitionId: 'files.write',
          definitionVersion: '2',
          status: 'running',
          toolInput: { path: '/workspace/live.txt', content: 'Original live write' },
          result: null,
          cancelRequestedAt: 1,
        },
      ]);
      await f.refreshing(true);
      expect(f.host.textContent).toContain('已请求停止，等待执行结果。');
      expect(toolObservationNotices()).toHaveLength(0);
      await f.refreshing(false);
      expect(toolObservationNotices()).toHaveLength(0);
      await f.observeExecutionOwner('unheld');
      expect(f.host.textContent).not.toContain('已请求停止，等待执行结果。');
    } finally {
      await f.close();
    }
  }
});

test('NativeDesktop marks an unowned active Run unverified without changing durable Run facts or issuing mutations', async () => {
  for (const waiting of [false, true]) {
    const f = fixture(true, false, '');
    f.runningParent();
    if (waiting) f.waitingParent();
    const originalRun = f.observedRun();
    const warning = () => f.host.querySelector('[aria-label="会话执行状态待核实"]');
    const sidebarSpinner = () =>
      f.host.querySelector(
        'button.session-row [aria-label="会话运行中"], button.session-row [aria-label="任务进行中"]',
      );
    try {
      await f.observeExecutionOwner('unheld');
      await f.render();
      await f.click('Original');
      expect(warning()).toBeNull();
      expect(sidebarSpinner()).toBeNull();
      expect(f.host.querySelector('.response-status') === null).toBe(true);
      expect(
        f.host.querySelector<HTMLButtonElement>('button[aria-label="停止任务"]')?.disabled,
      ).toBe(true);
      expect(f.host.querySelector('.agent-turn-status-label')?.textContent).not.toBe(
        '执行状态待核实',
      );
      expect(f.host.textContent).not.toContain('正在等待子 Agent 结果');
      expect(f.observedRun()).toEqual(originalRun);
      expect(f.observedRun()?.isActive).toBe(true);

      await f.observeExecutionOwner('held');
      expect(warning()).toBeNull();
      expect(sidebarSpinner()).not.toBeNull();
      expect(f.host.querySelector('.response-status')).toBeNull();
      expect(f.host.querySelector('button[aria-label="停止任务"]')).not.toBeNull();
      if (waiting)
        expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在等待');
      else expect(f.host.querySelector('.conversation-trace')).toBeNull();
      expect(f.observedRun()?.status).toBe(waiting ? 'waiting_execution' : 'running');
      expect(f.host.querySelector('.agent-turn')?.getAttribute('data-turn-status')).toBe(
        waiting ? 'waiting' : 'running',
      );

      await f.observeExecutionOwner('unknown');
      expect(warning()).toBeNull();
      expect(sidebarSpinner()).toBeNull();
      expect(f.host.querySelector('.response-status') === null).toBe(true);
      expect(
        f.host.querySelector<HTMLButtonElement>('button[aria-label="停止任务"]')?.disabled,
      ).toBe(true);
      expect(f.host.querySelector('.agent-turn-status-label')?.textContent).not.toBe(
        '执行状态待核实',
      );

      await f.observeExecutionOwner('unheld', true);
      expect(warning()).toBeNull();
      expect(f.host.querySelector('.response-status')).toBeNull();
      expect(
        f.host.querySelector<HTMLButtonElement>('button[aria-label="停止任务"]')?.disabled,
      ).toBe(true);
      expect(f.host.querySelector('.agent-turn-status-label')?.textContent).not.toBe(
        '执行状态待核实',
      );
      expect(sidebarSpinner()).toBeNull();
      expect(f.host.querySelector('button.session-row')?.getAttribute('aria-description')).toBe(
        '上次确认状态',
      );
      expect(f.observedRun()).toEqual(originalRun);
      const permittedReads = new Set([
        'attach',
        'state',
        'select',
        'directory',
        'messages',
        'messages.close',
        'draft.read',
        'input.models.read',
        'context.open',
        'context.chunk',
        'context.close',
        'runs.list',
        'toolMessages.list',
        'background.open',
        'background.close',
        'background.children.list',
        'modelSettings',
        'modelSettings.read',
        'modelInput.open',
        'modelInput.chunk',
        'modelInput.close',
        'outputs.query',
        'outputs.sources',
        'settings.skills.projects',
      ]);
      expect(f.requests.filter((request) => !permittedReads.has(request.method))).toEqual([]);
      const outputReads = f.requests.filter(
        (request) => request.method === 'outputs.query' || request.method === 'outputs.sources',
      );
      expect(outputReads).toMatchObject([
        {
          method: 'outputs.sources',
          generation: 1,
          scope: { storeId: 'store', sessionId: 'root' },
        },
        {
          method: 'outputs.query',
          generation: 1,
          scope: { storeId: 'store', sessionId: 'root' },
        },
      ]);
    } finally {
      await f.close();
    }
  }
});

for (const diagnostics of [false, true])
  test(`Native reconciles an unowned parent and its child detail without hiding saved child content; diagnostics=${diagnostics}`, async () => {
    const f = fixture(true, false, '');
    f.runningParent();
    const body: Parameters<typeof f.childBody>[0] = {
      upperSeq: '1',
      messages: [
        {
          id: 'child-message',
          sessionId: 'child',
          seq: '1',
          role: 'assistant',
          status: 'incomplete',
          runId: 'original-child-run',
          content: 'Saved child progress',
        },
      ],
      modelOutputs: [],
      presentation: {
        runs: [
          {
            id: 'original-child-run',
            sessionId: 'child',
            originStoreId: 'store',
            status: 'running',
            isActive: true,
            createdAt: 1000,
            finishedAt: null,
            reason: null,
          },
        ],
        tools: [],
        executions: ['child-wait-a', 'child-wait-b'].map((id) => ({
          id,
          kind: 'tool',
          originStoreId: 'store',
          sessionId: 'child',
          runId: 'original-child-run',
          definitionId: 'task.events',
          definitionVersion: '1',
          status: 'planned',
          inputReady: true,
          resultRevision: '0',
          cancelRequestedAt: null,
        })),
      },
    };
    f.childBody(body);
    try {
      await f.observeExecutionOwner('held');
      await f.render(diagnostics);
      await f.click('Original');
      await f.open();
      await f.waitForText('Saved child progress');
      const child = () => f.host.querySelector('.session-tab-child')!;
      const tools = child().querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
      expect(tools.getAttribute('aria-expanded')).toBe('false');
      await act(async () => tools.click());
      expect(tools.getAttribute('aria-expanded')).toBe('true');
      expect(child().textContent).toContain('等待 Agent 事件');
      expect(child().textContent).not.toContain('等待执行');
      expect(f.host.querySelector('.background-execution-status')?.textContent).toBe('工作中');
      const originalRun = f.observedRun();
      for (const owner of ['unheld', 'unknown'] as const) {
        await f.observeExecutionOwner(owner);
        expect(f.host.querySelectorAll('.response-status')).toHaveLength(0);
        expect(child().querySelectorAll('.tool-activity .shimmer')).toHaveLength(0);
        expect(child().textContent).toContain('Saved child progress');
        expect(child().querySelector('.conversation-trace-trigger')).not.toBeNull();
        expect(child().textContent).not.toContain('等待执行');
        expect(f.host.querySelector('.background-execution-status')?.textContent).toBe(
          diagnostics ? '执行状态待核实' : '工作中',
        );
        expect(f.host.querySelectorAll('.background-execution-stop')).toHaveLength(0);
        expect(f.observedRun()).toEqual(originalRun);
      }
      await f.observeExecutionOwner('held');
      expect(
        child().querySelector('.conversation-trace-trigger')?.getAttribute('aria-expanded'),
      ).toBe('true');
      expect(child().textContent).toContain('等待 Agent 事件');
      expect(f.host.querySelector('.background-execution-status')?.textContent).toBe('工作中');
      expect(
        f.requests.filter((request) => /submit|prepare|recover|cancel/.test(request.method)),
      ).toEqual([]);
    } finally {
      await f.close();
    }
  });

test('a standalone child creation among ordinary tools opens its exact read-only detail', async () => {
  const f = fixture(true, true);
  f.groupedParentCarrier();
  try {
    await f.releaseMetadata();
    await f.render();
    await f.click('Original');
    await until(
      () =>
        !!f.host
          .querySelector('.agent-turn .tool-activity:not(.child-agent-activity)')
          ?.textContent?.includes('已读取'),
    );
    expect(f.host.querySelector('.conversation-trace > button')).toBeNull();
    const child = f.host.querySelector<HTMLButtonElement>(
      '.conversation .child-agent-activity button[aria-label="查看子 Agent 详情：Live child"]',
    )!;
    expect(child).not.toBeNull();
    expect(child.disabled).toBe(false);
    expect(child.getAttribute('aria-expanded')).toBeNull();
    expect(child.closest('.conversation-trace')).toBeNull();
    expect(child.querySelector('.tool-agent-operation')?.textContent).toBe('工作中');
    const ordinary = f.host.querySelector<HTMLElement>(
      '.agent-turn .tool-activity:not(.child-agent-activity)',
    )!;
    expect(ordinary).not.toBeNull();
    expect(ordinary.textContent).toContain('已读取');
    expect(
      child.compareDocumentPosition(ordinary) &
        child.ownerDocument.defaultView!.Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    await act(async () => child.click());
    await f.waitForText('Child prefix');
    expect(f.host.querySelectorAll('[role="tab"]')).toHaveLength(1);
    expect(f.host.querySelector('[role="tab"]')?.textContent).toBe('Live child');
    const messageIcon = child.querySelector('[data-child-icon]')!;
    const tabIcon = f.host.querySelector('[role="tab"] [data-child-icon]')!;
    expect(tabIcon.getAttribute('data-child-icon')).toBe(
      messageIcon.getAttribute('data-child-icon'),
    );
    expect(tabIcon.getAttribute('data-child-color')).toBe(
      messageIcon.getAttribute('data-child-color'),
    );
    expect(child.closest('article')?.getAttribute('data-child-color')).toBe(
      tabIcon.getAttribute('data-child-color'),
    );
    expect(f.host.querySelector('.session-tab-child')?.textContent).toContain('Child prefix');
    expect(f.host.querySelector('.session-tab-child textarea.prompt-editor')).toBeNull();
    expect(ordinary.isConnected).toBe(true);
    expect(ordinary.textContent).toContain('已读取');
    expect(
      f.requests.filter((request) => request.method === 'background.child.open'),
    ).toMatchObject([{ method: 'background.child.open', generation: 1, executionId: 'job-1' }]);
    expect(
      f.requests.filter((request) =>
        /submit|prepare|recover|cancel|background\.stop/.test(request.method),
      ),
    ).toEqual([]);
  } finally {
    await f.close();
  }
});

test('Native starts adjacent creations in one disclosure while child identities arrive separately', async () => {
  const scenario = fixture(true, true);
  scenario.groupedParentCarrier();
  // The old independent identity hash maps these two distinct sessions to the same icon and color.
  const product = scenario.appendCreation('了解产品与使用方式', 'succeeded', 'child-f7au5q-mb2x8p');
  const architecture = scenario.appendCreation(
    '了解架构与实现',
    'succeeded',
    'child-1st5llg-1fqk3s7',
  );
  product.confirm();
  const childLabel = (title: string) => `查看子 Agent 详情：${title}`;
  const childButton = (title: string) =>
    scenario.host.querySelector<HTMLButtonElement>(
      `.conversation button[aria-label="${childLabel(title)}"]`,
    );
  const group = () =>
    scenario.host.querySelector('.conversation article.child-agent-creation-group');
  try {
    await scenario.releaseMetadata();
    await scenario.render();
    await scenario.click('Original');
    await until(() => !!group()?.querySelector('.tool-agent-name'));
    const article = group()!;
    const first = article.querySelector<HTMLButtonElement>(':scope > button')!;
    const memberNames = () =>
      [...first.querySelectorAll('.tool-agent-name')].map((name) => name.textContent);
    const separated = childButton('Live child');
    expect(separated).not.toBeNull();
    expect(childButton('了解产品与使用方式')).toBeNull();
    expect(childButton('了解架构与实现')).toBeNull();
    expect(memberNames()).toEqual(['了解产品与使用方式']);
    const firstDecorations = groupDecorations(first);
    expect(firstDecorations).toHaveLength(1);
    expect(first.querySelector('[data-slot="trace-description"]')?.textContent).toContain('工作中');
    expect(first.getAttribute('aria-expanded')).toBe('false');
    await act(async () => first.focus());

    architecture.confirm();
    await scenario.update('Child prefix');
    await until(() => memberNames().length === 2);
    expect(group() === article).toBe(true);
    expect(group()!.querySelector(':scope > button') === first).toBe(true);
    expect(first.ownerDocument.activeElement === first).toBe(true);
    expect(childButton('Live child') === separated).toBe(true);
    expect(first.getAttribute('aria-label')).toBe('了解产品与使用方式、了解架构与实现 工作中');
    expect(first.getAttribute('aria-expanded')).toBe('false');
    expect(memberNames()).toEqual(['了解产品与使用方式', '了解架构与实现']);
    const currentDecorations = groupDecorations(first);
    expect(currentDecorations).toHaveLength(2);
    expect(currentDecorations[0]).toEqual(firstDecorations[0]);
    expect(currentDecorations[0]?.shape).not.toBe(currentDecorations[1]?.shape);
    expect(currentDecorations[0]?.color).not.toBe(currentDecorations[1]?.color);
    expect(currentDecorations[0]?.drawing).not.toBe(currentDecorations[1]?.drawing);
    expect(article.querySelector('.conversation-trace-steps')).toBeNull();
    expect(childButton('了解产品与使用方式')).toBeNull();
    expect(childButton('了解架构与实现')).toBeNull();

    await act(async () => first.click());
    expect(first.getAttribute('aria-expanded')).toBe('true');
    await until(() => !!childButton('了解架构与实现'));
    const productButton = childButton('了解产品与使用方式')!;
    const architectureButton = childButton('了解架构与实现')!;
    for (const button of [productButton, architectureButton]) {
      expect(article.contains(button)).toBe(true);
      expect(button.disabled).toBe(false);
      expect(button.querySelector('.tool-agent-operation')?.textContent).toBe('工作中');
    }
    expect(
      scenario.requests.filter((request) => request.method === 'background.child.open'),
    ).toEqual([]);
    await scenario.edit('Keep the current draft');
    const input = scenario.host.querySelector('textarea.prompt-editor')!;
    await act(async () => architectureButton.focus());

    const testing = scenario.appendCreation('核查测试');
    testing.confirm();
    scenario.appendCreation('无法核对的创建', 'outcome_unknown');
    // An unknown receipt remains in this group. A visible phase starts the independent creation.
    scenario.appendAssistantPhase('开始独立检查交付物。');
    scenario.appendCreation('后续独立创建').confirm();
    await scenario.update('Child prefix');
    await until(() => memberNames().length === 3 && !!childButton('核查测试'));
    expect(group() === article).toBe(true);
    expect(first.getAttribute('aria-expanded')).toBe('true');
    expect(memberNames()).toEqual(['了解产品与使用方式', '了解架构与实现', '核查测试']);
    const expandedDecorations = groupDecorations(first);
    expect(expandedDecorations.slice(0, 2)).toEqual(currentDecorations);
    expect(new Set(expandedDecorations.map(({ shape }) => shape)).size).toBe(3);
    expect(new Set(expandedDecorations.map(({ color }) => color)).size).toBe(3);
    expect(new Set(expandedDecorations.map(({ drawing }) => drawing)).size).toBe(3);
    expect(childButton('了解产品与使用方式') === productButton).toBe(true);
    expect(childButton('了解架构与实现') === architectureButton).toBe(true);
    expect(architectureButton.ownerDocument.activeElement === architectureButton).toBe(true);
    await until(() => !!childButton('后续独立创建'));
    expect(article.contains(childButton('后续独立创建'))).toBe(false);
    const unknown = scenario.host.querySelector('article[aria-label="创建子 Agent · 结果未知"]');
    expect(unknown).not.toBeNull();
    expect(article.contains(unknown)).toBe(true);
    expect(article.textContent).not.toContain('开始独立检查交付物。');
    expect(scenario.host.querySelector('textarea.prompt-editor')).toBe(input);
    expect(promptValue(input)).toBe('Keep the current draft');

    const children = [
      ['了解产品与使用方式', product],
      ['了解架构与实现', architecture],
      ['核查测试', testing],
    ] as const;
    for (const [index, [title, target]] of children.entries()) {
      const decoration = expandedDecorations[index]!;
      const rowIcon = childButton(title)?.querySelector('[data-child-icon]');
      expect(childDecoration(rowIcon)).toEqual(decoration);
      const environmentIcon = scenario.host
        .querySelector(`[aria-label="会话摘要"] [data-execution-id="${target.carrier}"]`)
        ?.querySelector('[data-child-icon]');
      expect(childDecoration(environmentIcon)).toEqual(decoration);
      await scenario.click(childLabel(title));
      await until(
        () =>
          !!scenario.host
            .querySelector('.session-tab-child')
            ?.textContent?.includes(`Progress from ${title}`),
      );
      expect(
        scenario.requests.filter((request) => request.method === 'background.child.open').at(-1),
      ).toMatchObject({ executionId: target.carrier });
      const tabIcon = scenario.host.querySelector('[role="tab"] [data-child-icon]');
      expect(childDecoration(tabIcon)).toEqual(decoration);
      await scenario.click(`关闭标签页：${title}`);
      expect(group() === article).toBe(true);
      expect(first.getAttribute('aria-expanded')).toBe('true');
      expect(promptValue(input)).toBe('Keep the current draft');
    }
    expect(
      scenario.requests.filter((request) => /submit|prepare|recover|cancel/.test(request.method)),
    ).toEqual([]);
  } finally {
    await scenario.close();
  }
});

for (const [firstOutcome, secondOutcome, firstLabel, secondLabel] of [
  ['succeeded', 'succeeded', '已完成', '已完成'],
  ['succeeded', 'failed', '已完成', '失败'],
  ['cancelled', 'outcome_unknown', '已取消', '结果未知'],
] as const) {
  test(`Native updates the same child group through ${firstOutcome} and ${secondOutcome}`, async () => {
    const scenario = fixture(true, true);
    scenario.groupedParentCarrier();
    const first = scenario.appendCreation('项目入口');
    const second = scenario.appendCreation('核心架构');
    first.confirm();
    second.confirm();
    const group = () =>
      scenario.host.querySelector('.conversation article.child-agent-creation-group');
    const member = (name: string) =>
      group()?.querySelector<HTMLButtonElement>(`button[aria-label="查看子 Agent 详情：${name}"]`);
    const status = (name: string) =>
      member(name)?.querySelector('.tool-agent-operation')?.textContent;
    try {
      await scenario.releaseMetadata();
      await scenario.render();
      await scenario.click('Original');
      await until(() => group()?.textContent?.includes('项目入口、核心架构') === true);
      const article = group()!;
      const trigger = article.querySelector<HTMLButtonElement>(':scope > button')!;
      const summary = () => trigger.getAttribute('aria-label');
      expect(summary()).toBe('项目入口、核心架构 工作中');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      await act(async () => {
        trigger.focus();
        trigger.click();
      });
      const firstRow = member('项目入口')!;
      const secondRow = member('核心架构')!;
      expect(status('项目入口')).toBe('工作中');
      expect(status('核心架构')).toBe('工作中');
      const allRows = () => [
        ...article.querySelectorAll('.conversation-trace-steps .child-agent-creation-link'),
      ];
      expect(allRows()).toEqual([firstRow, secondRow]);
      await act(async () => firstRow.focus());

      first.settle(firstOutcome);
      await scenario.update('Child prefix');
      await until(() => status('项目入口') === firstLabel);
      const firstSettled: [name: string, status: string][] = [
        ['项目入口', firstLabel],
        ['核心架构', '工作中'],
      ];
      if (firstOutcome === 'cancelled') firstSettled.reverse();
      expect(summary()).toBe(firstSettled.map(([name, label]) => `${name} ${label}`).join(' · '));
      expect(
        [...trigger.querySelectorAll('.tool-agent-name')].map((title) => title.textContent),
      ).toEqual(firstSettled.map(([name]) => name));
      expect(
        [...trigger.querySelectorAll('[data-slot="trace-description"]')].map(
          (description) => description.textContent,
        ),
      ).toEqual(firstSettled.map(([, label]) => label));
      expect(status('核心架构')).toBe('工作中');
      expect(allRows()).toEqual([firstRow, secondRow]);
      expect(firstRow.ownerDocument.activeElement === firstRow).toBe(true);

      second.settle(secondOutcome);
      await scenario.update('Child prefix');
      const finalSummary =
        firstOutcome === secondOutcome
          ? `项目入口、核心架构 ${firstLabel}`
          : `项目入口 ${firstLabel} · 核心架构 ${secondLabel}`;
      await until(() => status('核心架构') === secondLabel);
      expect(summary()).toBe(finalSummary);
      expect(group() === article).toBe(true);
      expect(article.querySelector(':scope > button') === trigger).toBe(true);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(firstRow.ownerDocument.activeElement === firstRow).toBe(true);
      expect(allRows()).toEqual([firstRow, secondRow]);
      expect(status('项目入口')).toBe(firstLabel);
      expect(status('核心架构')).toBe(secondLabel);
    } finally {
      await scenario.close();
    }
  });
}

test('Native preserves the focused child link when an earlier creation joins an open group', async () => {
  const scenario = fixture(true, true);
  scenario.groupedParentCarrier();
  const earlier = scenario.appendCreation('先创建的子 Agent');
  scenario.appendCreation('已核实的第二项').confirm();
  scenario.appendCreation('已核实的第三项').confirm();
  const group = () =>
    scenario.host.querySelector('.conversation article.child-agent-creation-group');
  try {
    await scenario.releaseMetadata();
    await scenario.render();
    await scenario.click('Original');
    await until(() => !!group());
    const article = group()!;
    const trigger = article.querySelector<HTMLButtonElement>(':scope > button')!;
    const memberNames = () =>
      [...trigger.querySelectorAll('.tool-agent-name')].map((name) => name.textContent);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(memberNames()).toEqual(['已核实的第二项', '已核实的第三项']);
    const originalDecorations = groupDecorations(trigger);
    await act(async () => trigger.click());
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const member = article.querySelector<HTMLButtonElement>(
      'button[aria-label="查看子 Agent 详情：已核实的第二项"]',
    )!;
    expect(member).not.toBeNull();
    await act(async () => member.focus());
    earlier.confirm();
    await scenario.update('Child prefix');
    await until(() => memberNames().length === 3);
    expect(group() === article).toBe(true);
    expect(article.querySelector(':scope > button') === trigger).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(member.ownerDocument.activeElement === member).toBe(true);
    expect(memberNames()).toEqual(['先创建的子 Agent', '已核实的第二项', '已核实的第三项']);
    expect(groupDecorations(trigger).slice(1)).toEqual(originalDecorations);
    expect(
      [...article.querySelectorAll('.conversation-trace-steps .tool-agent-name')].map(
        (name) => name.textContent,
      ),
    ).toEqual(['先创建的子 Agent', '已核实的第二项', '已核实的第三项']);
  } finally {
    await scenario.close();
  }
});

test('task rows for the same child open the exact report once and preserve the complete conversation', async () => {
  const f = fixture(false, true);
  f.groupedParentCarrier();
  const updated = f.appendCreation('Live child', 'succeeded', 'child', 'task.follow_up');
  updated.confirm();
  const originalRun = f.childReceipt('job-1', '核对 3.7');
  const updatedRun = f.childReceipt(updated.carrier, '复核 3.8');
  f.childBody({
    upperSeq: '4',
    messages: [originalRun, updatedRun].flatMap((run, index) => [
      {
        id: `task-${index}`,
        sessionId: 'child',
        runId: run.id,
        seq: String(index * 2 + 1),
        role: 'user' as const,
        status: 'complete' as const,
        content: `Assignment ${index}`,
      },
      {
        id: `report-${index}`,
        sessionId: 'child',
        runId: run.id,
        seq: String(index * 2 + 2),
        role: 'assistant' as const,
        status: 'complete' as const,
        content: `Final report ${index}`,
      },
    ]),
    modelOutputs: [],
    presentation: { runs: [originalRun, updatedRun], tools: [], executions: [] },
  });
  const report = (index: number) =>
    f.host.querySelector<HTMLElement>(
      `.session-tab-child article[data-message-id="report-${index}"]`,
    );
  const focused = () => f.host.ownerDocument.activeElement;
  const openTask = async (carrier: string) => {
    const followUp = carrier === updated.carrier;
    if (followUp) await f.click('向【Live child】发送消息');
    const button = f.host.querySelector<HTMLButtonElement>(
      followUp
        ? '.conversation button.tool-child-detail[aria-label="查看子 Agent 详情：Live child"]'
        : `.conversation [data-dispatch-id="${carrier}"] button.child-agent-creation-link`,
    );
    expect(button).toBeTruthy();
    await act(async () => button!.click());
  };
  try {
    await f.releaseMetadata();
    await f.render();
    await f.click('Original');
    expect(f.host.querySelector('[data-agent-result-source]')).toBeNull();
    for (const [carrier, index] of [
      [updated.carrier, 1],
      ['job-1', 0],
    ] as const) {
      await openTask(carrier);
      await until(() => !!report(index) && focused() === report(index));
      expect(f.host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
        'Live child',
      );
      expect(report(1 - index)?.textContent).toContain(`Final report ${1 - index}`);
    }
    const viewport = f.host.querySelector<HTMLElement>(
      '.session-tab-child .conversation-viewport',
    )!;
    await act(async () => viewport.focus());
    await f.update('Ignored fallback');
    expect(focused()).toBe(viewport);
    expect(focused()).not.toBe(report(0));
    const copy = f.host.querySelector(
      '.session-tab-child [data-message-id="task-0"] [data-copy-state]',
    );
    expect(copy).toBeTruthy();
    const openRequests = () =>
      f.requests.filter((request) => request.method === 'background.child.open');
    const beforeRepeats = openRequests().length;
    for (let index = 0; index < 3; index++) {
      await openTask('job-1');
      expect(focused() === viewport).toBe(true);
      expect(
        f.host.querySelector('.session-tab-child [data-message-id="task-0"] [data-copy-state]') ===
          copy,
      ).toBe(true);
    }
    expect(openRequests()).toHaveLength(beforeRepeats);
    expect(openRequests().slice(0, 2)).toMatchObject([
      { executionId: updated.carrier },
      { executionId: 'job-1' },
    ]);
    expect(
      f.requests.filter((request) => /submit|prepare|recover|cancel/.test(request.method)),
    ).toEqual([]);
  } finally {
    await f.close();
  }
});

test('a completed child uses the shared collapsed process, concise exploration and verified final reply while preserving its parent', async () => {
  const f = fixture();
  const reply = '# Child final answer\n\n**Verified** child reply 雪🙂\r\n',
    output = { complete: true, content: reply, reasoning: '', toolCalls: [] },
    encoded = JSON.stringify(output);
  const snapshot: ModelOutputSnapshot = {
    storeId: 'store',
    sessionId: 'child',
    rootSessionId: 'root',
    runId: 'finished-child-run',
    executionId: 'child-model',
    originCommandId: 'child-work',
    rootWorkCommandId: 'start',
    rootWorkSeq: '1',
    attempt: 1,
    status: 'succeeded',
    snapshotCursor: '1',
    bodyHash: createHash('sha256').update(encoded).digest('hex'),
    bodyBytes: String(Buffer.byteLength(encoded)),
    contentBytes: String(Buffer.byteLength(reply)),
    reasoningBytes: '0',
    output,
  };
  const rows: Message[] = [
    { id: 'child-user', role: 'user', content: 'Inspect the child files' },
    {
      id: 'child-explanation',
      role: 'assistant',
      content: 'Child process explanation',
      toolCalls: [
        { id: 'read-a', name: 'files.read', arguments: '{"path":"child-a.txt"}' },
        { id: 'read-b', name: 'files.read', arguments: '{"path":"child-b.txt"}' },
      ],
    },
    {
      id: 'child-read-a',
      role: 'tool',
      content: 'RAW_CHILD_RECEIPT_A',
      sourceIds: ['child-tool-a'],
      toolCallId: 'read-a',
    },
    {
      id: 'child-read-b',
      role: 'tool',
      content: 'RAW_CHILD_RECEIPT_B',
      sourceIds: ['child-tool-b'],
      toolCallId: 'read-b',
    },
    {
      id: 'child-final',
      role: 'assistant',
      content: 'CHILD_REPLY_PREVIEW',
      outputBody: {
        kind: 'model_output',
        executionId: snapshot.executionId,
        complete: true,
        contentBytes: snapshot.contentBytes,
        reasoningBytes: '0',
        toolCallCount: 0,
      },
    },
  ].map((row, index) => ({
    ...row,
    sessionId: 'child',
    runId: snapshot.runId,
    seq: String(index + 1),
    status: 'complete',
  })) as Message[];
  const completedBody: Parameters<typeof f.childBody>[0] = {
    upperSeq: '5',
    messages: rows,
    modelOutputs: [{ messageId: 'child-final', snapshot }],
    presentation: {
      runs: [
        {
          id: snapshot.runId!,
          sessionId: 'child',
          originStoreId: 'store',
          status: 'completed',
          isActive: false,
          createdAt: 1000,
          finishedAt: 3000,
          reason: null,
        },
      ],
      tools: ['a', 'b'].map((suffix) => ({
        messageId: `child-read-${suffix}`,
        executionId: `child-tool-${suffix}`,
        definitionId: 'files.read',
        definitionVersion: '5',
        status: 'succeeded',
        resultRevision: '1',
        target: `child-${suffix}.txt`,
      })),
      executions: [],
    },
  };
  f.childBody(completedBody);
  try {
    await f.render();
    await f.click('Original');
    await f.edit('Keep the parent draft exactly 雪🙂');
    const parentNode = [...f.host.querySelectorAll('p')].find(
      (node) => node.textContent === 'Parent transcript',
    );
    expect(parentNode).toBeDefined();
    const beforeChild = f.requests.length;
    await f.open();
    await f.waitForText('Child final answer');
    const child = f.host.querySelector('.session-tab-child')!;
    expect(child.querySelector('.native-child-detail-heading')).toBeNull();
    expect(child.textContent).not.toContain('刷新子日志');
    expect(child.textContent).not.toContain('子 Agent 会话仅供查看。');
    const final = child.querySelector('.agent-turn-final');
    expect(final).not.toBeNull();
    expect(final!.querySelector('h1')!.textContent).toBe('Child final answer');
    expect(final!.querySelector('strong')!.textContent).toBe('Verified');
    expect(final!.textContent).not.toContain('Child process explanation');
    expect(f.host.textContent).not.toContain('CHILD_REPLY_PREVIEW');
    expect(f.host.textContent).toContain('Parent transcript');
    expect(f.host.querySelector('textarea.prompt-editor')).not.toBeNull();
    const process = child.querySelector<HTMLButtonElement>('.agent-turn-summary')!;
    expect(process.getAttribute('aria-expanded')).toBe('false');
    const copy = final!.querySelector<HTMLButtonElement>('.message-copy')!;
    expect(copy.getAttribute('aria-label')).toBe('复制本轮Agent回复');
    await f.click('复制本轮Agent回复');
    expect(f.copied).toEqual([reply]);
    await act(async () => process.click());
    expect(f.host.textContent).toContain('Child process explanation');
    const exploration = child.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
    expect(exploration).not.toBeNull();
    expect(exploration.textContent).toBe('已读取 2 个文件');
    expect(exploration.textContent).not.toContain('已搜索内容');
    expect(exploration.textContent).not.toContain('已完成 2 项');
    expect(child.textContent).not.toContain('files.read · 5');
    await act(async () => exploration.click());
    await f.waitForText('child-b.txt');
    expect(child.querySelectorAll('.conversation-trace-steps .tool-activity')).toHaveLength(2);
    expect(f.host.textContent).toContain('child-a.txt');
    expect(f.host.textContent).toContain('child-b.txt');
    expect(f.host.textContent).toContain('读取');
    expect(f.host.textContent).not.toContain('状态待核对');
    expect(f.host.textContent).not.toContain('RAW_CHILD_RECEIPT_A');
    expect(f.host.textContent).not.toContain('RAW_CHILD_RECEIPT_B');
    const paths = [...child.querySelectorAll<HTMLButtonElement>('button.file-link')];
    expect(paths.map((button) => button.textContent)).toEqual(['child-a.txt', 'child-b.txt']);
    for (const button of paths) {
      expect(button.disabled).toBe(true);
      expect(button.dataset.readGated).toBe('true');
    }
    expect(child.querySelectorAll('.composer-attachments')).toHaveLength(0);
    f.scopedEnvironment();
    await f.refreshing(true);
    expect(child.querySelector('.agent-turn-final') === final).toBe(true);
    expect(final!.querySelector('.message-copy') === copy).toBe(true);
    expect(copy.getAttribute('aria-disabled')).toBeNull();
    expect(copy.getAttribute('data-copy-state')).toBe('copied');
    await f.refreshing(false);
    const childRequests = f.requests.slice(beforeChild);
    expect(
      childRequests.filter(
        (request) =>
          request.method.startsWith('toolMessages.') ||
          request.method.startsWith('fileTargets.') ||
          request.method === 'messages',
      ),
    ).toHaveLength(0);
    expect(
      childRequests.filter(
        (request) =>
          /^(input|permission|interaction|messageFile)\./.test(request.method) &&
          !request.method.endsWith('.read'),
      ),
    ).toHaveLength(0);
    f.childBody({
      ...completedBody,
      presentation: { ...completedBody.presentation!, unavailable: true },
    });
    const beforeRefresh = f.requests.length;
    await f.update('Child metadata unavailable');
    await until(() =>
      f.requests.slice(beforeRefresh).some((r) => r.method === 'background.child.close'),
    );
    expect(child.textContent).not.toContain('无法核对子会话轮次或工具状态');
    expect(child.querySelector('.agent-turn-final')!.textContent).toContain('Verified child reply');
    expect(
      child.querySelector('.agent-turn-final .message-copy')!.getAttribute('aria-disabled'),
    ).not.toBe('true');
    await act(async () =>
      child.querySelector<HTMLButtonElement>('.agent-turn-final .message-copy')!.click(),
    );
    expect(f.copied).toEqual([reply, reply]);
    await f.unavailable(true);
    expect(child.querySelector('.agent-turn-final')!.textContent).toContain('Verified child reply');
    expect(
      child.querySelector('.agent-turn-final .message-copy')!.getAttribute('aria-disabled'),
    ).toBe('true');
    await act(async () =>
      child.querySelector<HTMLButtonElement>('.agent-turn-final .message-copy')!.click(),
    );
    expect(f.copied).toEqual([reply, reply]);
    await f.unavailable(false);
    for (
      let attempt = 0;
      attempt < 50 &&
      child.querySelector('.agent-turn-final .message-copy')?.getAttribute('aria-disabled') ===
        'true';
      attempt++
    )
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
    expect(
      child.querySelector('.agent-turn-final .message-copy')!.getAttribute('aria-disabled'),
    ).not.toBe('true');
    await act(async () =>
      child.querySelector<HTMLButtonElement>('.agent-turn-final .message-copy')!.click(),
    );
    expect(f.copied).toEqual([reply, reply, reply]);
    await f.click('关闭标签页：Live child');
    await f.waitForText('Parent transcript');
    expect(f.host.contains(parentNode!)).toBe(true);
    expect(promptValue(f.host.querySelector('textarea.prompt-editor'))).toBe(
      'Keep the parent draft exactly 雪🙂',
    );
  } finally {
    await f.close();
  }
});

test('child metadata failure keeps its verified transcript readable and restores presentation automatically', async () => {
  const f = fixture();
  const body = {
    upperSeq: '1',
    messages: [
      {
        id: 'readable-child',
        sessionId: 'child',
        runId: null,
        seq: '1',
        role: 'assistant' as const,
        status: 'complete' as const,
        content: 'Verified child text while metadata is unavailable',
      },
    ],
    modelOutputs: [],
    presentation: { runs: [], tools: [], executions: [] },
  };
  f.childBody({ ...body, presentation: { ...body.presentation, unavailable: true } });
  try {
    await f.render();
    await f.click('Original');
    await f.open();
    await f.waitForText(body.messages[0]!.content);
    expect(f.host.textContent).toContain(body.messages[0]!.content);
    expect(f.host.querySelector('.session-tab-child [role="alert"]')).toBeNull();
    expect(f.host.textContent).not.toContain('无法核对子会话轮次或工具状态');
    expect(f.host.textContent).not.toContain('子日志读取失败');
    const previousOpens = f.requests.filter(
      (request) => request.method === 'background.child.open',
    ).length;
    f.childBody(body);
    await until(
      () =>
        f.requests.filter((request) => request.method === 'background.child.open').length >
        previousOpens,
    );
    for (
      let attempt = 0;
      attempt < 50 && f.host.querySelector('.session-tab-child [role="alert"]');
      attempt++
    )
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
    expect(f.host.querySelector('.session-tab-child [role="alert"]')).toBeNull();
    expect(f.host.textContent).toContain(body.messages[0]!.content);
    expect(
      f.requests.some(
        (request) => request.method === 'caller.submit' || request.method === 'submit',
      ),
    ).toBe(false);
  } finally {
    await f.close();
  }
});

for (const diagnostics of [false, true])
  test(`reconciled terminal facts retire cached owner warnings in the selected conversation and environment; diagnostics=${diagnostics}`, async () => {
    for (const status of ['interrupted', 'completed'] as const) {
      const f = fixture(true, false, '');
      f.runningParent();
      try {
        await f.observeExecutionOwner('unheld');
        await f.render(diagnostics);
        await f.click('Original');
        expect(f.host.querySelectorAll('[aria-label="会话执行状态待核实"]')).toHaveLength(
          diagnostics ? 1 : 0,
        );
        expect(f.host.querySelector('.background-execution-status')?.textContent).toBe(
          diagnostics ? '执行状态待核实' : '工作中',
        );
        f.settleParent(status);
        await f.updateParent('Saved parent content after reconciliation');
        expect(f.host.querySelectorAll('[aria-label="会话执行状态待核实"]')).toHaveLength(0);
        expect(f.host.querySelector('.agent-turn-status-label')?.textContent).not.toBe(
          '执行状态待核实',
        );
        expect(f.host.querySelector('.background-execution-status')?.textContent).toBe('已取消');
        expect(f.host.querySelectorAll('.response-status')).toHaveLength(0);
        const message = () => f.host.querySelector('[data-message-id="parent-message"]');
        const messageReads = () =>
          f.requests.filter((request) => request.method === 'messages').length;
        const readsBeforeToggle = messageReads();
        expect(message()?.textContent).toContain('Saved parent content after reconciliation');
        expect(f.host.querySelector('.conversation-trace')).toBeNull();
        expect(f.host.querySelector('.agent-turn')?.getAttribute('data-turn-status')).toBe(
          status === 'interrupted' ? 'aborted' : 'completed',
        );
        expect(messageReads()).toBe(readsBeforeToggle);
        expect(
          f.requests.some((request) =>
            ['submit', 'caller.submit', 'conversation.send', 'createSession'].includes(
              request.method,
            ),
          ),
        ).toBe(false);
      } finally {
        await f.close();
      }
    }
  });

test('an owner observation for an earlier Run cannot mark a later active Run unconfirmed', async () => {
  const f = fixture(true, false, '');
  f.runningParent();
  try {
    await f.observeExecutionOwner('unknown');
    await f.render();
    await f.click('Original');
    expect(f.host.querySelectorAll('[aria-label="会话执行状态待核实"]')).toHaveLength(0);
    f.replaceParentRun('later-parent-run');
    f.runningParent();
    f.streamingParent();
    await f.updateParent('Later active parent content');
    expect(f.host.querySelectorAll('[aria-label="会话执行状态待核实"]')).toHaveLength(0);
    expect(f.host.querySelector('.conversation .message.assistant')?.textContent).toContain(
      'Later active parent content',
    );
    expect(f.host.querySelector('button[aria-label="停止任务"]')).not.toBeNull();
    expect(f.host.querySelector('.background-execution-status')?.textContent).toBe('工作中');
    await f.observeExecutionOwner('unknown');
    expect(f.host.querySelectorAll('[aria-label="会话执行状态待核实"]')).toHaveLength(0);
    expect(f.host.querySelectorAll('.response-status')).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('ordinary Native input queues on the exact Run for held, unheld and unknown execution', async () => {
  for (const owner of ['unheld', 'unknown', 'held'] as const) {
    const f = fixture(true, false, '');
    f.runningParent();
    const original = f.observedRun();
    try {
      await f.observeExecutionOwner(owner);
      await f.render();
      await f.click('Original');
      await f.edit('continue exact input 雪🙂');
      const label = '排队后续输入';
      const send = () => f.host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
      if (owner === 'held') expect(send()?.disabled).toBe(true);
      else
        expect(
          f.host.querySelector<HTMLButtonElement>('button[aria-label="停止任务"]')?.disabled,
        ).toBe(true);
      await f.click('选择模型');
      await until(() => !!f.host.ownerDocument.querySelector('[aria-label="选择模型 model"]'));
      await act(async () => {
        const choice = f.host.ownerDocument.querySelector<HTMLElement>(
          '[aria-label="选择模型 model"]',
        );
        expect(choice).not.toBeNull();
        choice!.click();
      });
      await act(async () => {
        const popup = f.host.ownerDocument.querySelector('[aria-label="模型与思考程度"]')!;
        popup.dispatchEvent(
          new f.host.ownerDocument.defaultView!.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
          }),
        );
      });
      await until(() => !!send() && !send()!.disabled);
      await f.click(label);
      expect(f.requests.filter((request) => request.method === 'draft.write')).toEqual([
        expect.objectContaining({
          sessionId: 'root',
          generation: 1,
          revision: 1,
          content: 'continue exact input 雪🙂',
        }),
      ]);
      const submissions = f.requests.filter(
        (request): request is Extract<NativeRequest, { method: 'submit' }> =>
          request.method === 'submit',
      );
      expect(submissions).toHaveLength(1);
      expect(submissions[0]).toMatchObject({
        generation: 1,
        sessionId: 'root',
        intent: {
          kind: 'input.follow_up',
          expectedStoreId: 'store',
          content: 'continue exact input 雪🙂',
          contextSelectionId: 'context',
          afterRunId: original!.id,
          modelId: 'model',
        },
      });
      expect(submissions[0]!.intent).toMatchObject({
        extensionInputs: [
          { extensionId: 'builtin.planning', definitionVersion: '1', input: { mode: 'revision' } },
        ],
      });
      expect(f.observedRun()).toEqual(original);
    } finally {
      await f.close();
    }
  }
});
