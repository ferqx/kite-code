import { expect, test } from 'bun:test';
import {
  projectTrajectory,
  type TrajectoryEvent,
  trajectoryEventSchema,
} from '@kite-ai/trajectory';
import { act } from 'react';
import {
  absent,
  all,
  assertCleanDetailChrome,
  assertThoughtOnly,
  buildTrajectoryTree,
  checkbox,
  clearFilters,
  click,
  detail,
  dom,
  facts,
  harness,
  material,
  node,
  openMenu,
  select,
  TestResizeObserver,
  tab,
  tabLabels,
  thinkingId,
} from './fixture';

export function registerNavigationTests() {
  test('routine output collection stays out of the process and overview while failures remain visible', async () => {
    const { events, tool } = facts();
    const registration = 'register-outputs';
    const collector = 'collect-outputs';
    const failedCollector = 'failed-collector';
    const unrelated = 'other-collector';
    const append = (
      executionId: string,
      definitionId: string,
      phase: 'planned' | 'running' | 'completed' | 'failed',
      parentExecutionId?: string,
    ) => {
      const sequence = events.length + 1;
      events.push(
        trajectoryEventSchema.parse({
          ...tool,
          sequence: String(sequence),
          eventId: `te_${sequence.toString(16).padStart(64, '0')}`,
          origin: { storeId: 'store', cursor: String(sequence) },
          sourceRecordRevision: String(sequence),
          occurredAt: sequence * 1000,
          runId: undefined,
          runOriginStoreId: undefined,
          executionOriginStoreId: 'store',
          parentExecutionOriginStoreId: parentExecutionId && 'store',
          executionId,
          parentExecutionId,
          kind: 'job',
          phase,
          recordedStatus: phase === 'completed' ? 'succeeded' : phase,
          attributes: { definitionId, definitionVersion: '1' },
          evidenceRefs: [],
        }),
      );
      return events.at(-1)!.sequence;
    };
    append(unrelated, 'extension/collect', 'completed');
    const planned = append(registration, 'builtin.files/collect-outputs', 'planned');
    append(collector, 'builtin.files/collect', 'planned', registration);
    const running = append(collector, 'builtin.files/collect', 'running', registration);
    append(registration, 'builtin.files/collect-outputs', 'completed');
    append(collector, 'builtin.files/collect', 'completed', registration);
    append(failedCollector, 'builtin.files/collect', 'failed', registration);
    const h = harness(events, planned);
    const marker = (id: string) =>
      document.querySelector(`[data-trajectory-marker="execution:${id}"]`);
    const assertHidden = () => {
      for (const id of [registration, collector]) {
        absent(`execution:${id}`);
        expect(marker(id)).toBeNull();
      }
    };
    await h.render();
    assertHidden();
    const originalRow = node(`execution:${unrelated}`);
    await h.setState({ ...h.state(), cursor: running });
    assertHidden();
    await h.setState({ ...h.state(), cursor: events.at(-1)!.sequence });
    assertHidden();
    expect(node(`execution:${unrelated}`)).toBe(originalRow);
    expect(node(`execution:${failedCollector}`)).toBeDefined();
    expect(marker(failedCollector)).not.toBeNull();
    await select(`execution:${unrelated}`);
    await all();
    for (const id of [registration, collector]) expect(node(`execution:${id}`)).toBeDefined();
    expect(detail()).not.toBeNull();
    await all();
    assertHidden();
    expect(node(`execution:${unrelated}`)).toBe(originalRow);
    expect(detail()).not.toBeNull();
  });

  test('old reference-backed loops expose exact system, user context, reasoning and output without inventing message events', async () => {
    const f = facts();
    const planned = f.events.find(
      (event) => event.executionId === 'retry' && event.phase === 'planned',
    )!;
    planned.evidenceRefs.push(material('retry-input', 'model_input'));
    for (const event of f.events)
      if (event.kind === 'model') event.attributes.definitionId = 'model-opaque-binding';
    const original = JSON.stringify(f.events);
    const h = harness(f.events, f.events.at(-1)!.sequence);
    h.values.set('retry-input', {
      request: {
        modelId: 'model-opaque-binding',
        messages: [
          { role: 'system', content: '准确系统指令：保留权限检查。' },
          { role: 'system', content: '第二条系统指令：只核对原始证据。' },
          { role: 'user', content: '用户原文：请检查登录跳转。' },
          {
            role: 'user',
            content: '第二条用户上下文：保留当前阅读位置。原来源标识：这段属于用户正文。',
          },
        ],
        tools: [
          {
            id: 'files.read',
            definitionVersion: 'fixture-public-version',
            description: '读取公开文件内容。',
            inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
          },
        ],
      },
      metadata: {
        adapter: {
          availability: 'available',
          provider: { availability: 'available', modelId: 'actual-provider-model' },
        },
      },
    });
    h.values.set('input', {
      request: {
        modelId: 'model-opaque-binding',
        messages: [
          { role: 'user', content: '首次请求用户原文。' },
          { role: 'user', content: '首次请求第二条上下文。' },
        ],
        tools: [],
      },
    });
    h.values.set('retry-result', {
      content: 'Agent 原输出：登录跳转已核对。',
      reasoning: '已保存思考：先核对来源，再检查守卫。',
      reasoning_encrypted: 'PRIVATE-ENCRYPTED-SENTINEL',
      toolCalls: [],
      complete: true,
    });
    await h.render();
    const row = (part: string) =>
      document.querySelector<HTMLElement>(`[data-trajectory-row="execution:model:part:${part}"]`)!;
    expect(document.querySelector('[data-trajectory-row="execution:model"]')).toBeNull();
    expect(document.body.textContent).not.toContain('决策步骤');
    expect(row('system').textContent).toContain('系统提示词');
    expect(row('input').textContent).toContain('本次请求上下文');
    expect(row('thinking').textContent).toContain('思考');
    expect(row('reply').textContent).toContain('本次输出');
    expect(document.body.textContent).not.toContain('已保存思考：先核对来源');
    expect(document.body.textContent).not.toContain('actual-provider-model');
    const table = document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!;
    await act(() => {
      row('system').querySelector<HTMLButtonElement>('.trajectory-node-select')!.focus();
      table.scrollTop = 152;
      table.dispatchEvent(new dom.window.Event('scroll', { bubbles: true }));
      row('thinking').querySelector<HTMLButtonElement>('.trajectory-node-select')!.focus();
    });
    expect(h.opened).toHaveLength(0);
    expect(row('system').dataset.trajectoryParent).toBe('session');
    for (const part of ['input', 'thinking', 'reply']) {
      expect(row(part).dataset.trajectoryParent).toBe('run:run');
      expect(row(part).dataset.depth).toBe(node('execution:tool').dataset.depth);
      expect(row(part).querySelector('.trajectory-node-collapse')).toBeNull();
    }
    expect(node('run:run').querySelector('.trajectory-run-count')).toBeNull();
    expect(h.opened).toHaveLength(0);
    for (const part of ['system', 'input', 'thinking', 'reply']) {
      await act(() =>
        row(part).querySelector<HTMLButtonElement>('.trajectory-node-select')!.click(),
      );
      expect(h.state().selectedNodeId).toBe(`execution:model:part:${part}`);
      expect(detail().textContent).not.toContain('PRIVATE-ENCRYPTED-SENTINEL');
      expect(detail().textContent).not.toContain('不在当前筛选结果');
      expect(detail().querySelector('dt')?.textContent).not.toBe('父级');
      assertCleanDetailChrome();
      if (part === 'system' || part === 'input') {
        const second =
          part === 'system'
            ? '第二条系统指令：只核对原始证据。'
            : '第二条用户上下文：保留当前阅读位置。';
        const triggers = detail().querySelectorAll('[data-slot="accordion-trigger"]');
        expect(triggers).toHaveLength(part === 'system' ? 0 : 2);
        expect(detail().textContent).not.toContain('来源 #');
        expect(detail().querySelector('.trajectory-material-source')).toBeNull();
        const reads = h.opened.length;
        if (part === 'system') {
          expect(detail().textContent).toContain('准确系统指令：保留权限检查。');
          expect(detail().textContent).toContain(second);
          expect(detail().textContent!.indexOf('准确系统指令')).toBeLessThan(
            detail().textContent!.indexOf(second),
          );
        } else {
          expect(triggers[0]!.getAttribute('aria-expanded')).toBe('true');
          expect(triggers[1]!.getAttribute('aria-expanded')).toBe('false');
          expect(detail().textContent).not.toContain(second);
          await click('用户上下文 · 2');
          expect(detail().textContent).toContain(second);
          expect(detail().textContent).toContain('原来源标识：这段属于用户正文。');
          expect(triggers[0]!.getAttribute('aria-expanded')).toBe('true');
          expect(triggers[1]!.getAttribute('aria-expanded')).toBe('true');
          await click('用户上下文 · 1');
          expect(triggers[0]!.getAttribute('aria-expanded')).toBe('false');
          expect(detail().textContent).toContain(second);
          await click('用户上下文 · 2');
          expect(detail().textContent).not.toContain(second);
        }
        expect(h.opened).toHaveLength(reads);
        expect(h.state().selectedNodeId).toBe(`execution:model:part:${part}`);
        if (part === 'system') {
          await tab('工具');
          assertCleanDetailChrome();
          expect(detail().textContent).toContain('files.read');
          expect(detail().textContent).not.toContain('来源 #');
          expect(detail().querySelector('[aria-label="轨迹证据"]')?.getAttribute('title')).toBe(
            '材料版本：retry-input-version',
          );
          const tool =
            detail().querySelector<HTMLDetailsElement>('.trajectory-request-tool') ??
            detail().querySelector<HTMLDetailsElement>('[aria-label="工具定义"] details');
          expect(tool).not.toBeNull();
          const reads = h.opened.length;
          await act(async () => {
            tool!.querySelector('summary')!.click();
            await new Promise((resolve) => setTimeout(resolve, 5));
          });
          expect(detail().querySelector('[aria-label="原公开 JSON"]')?.textContent).toContain(
            'path',
          );
          expect(h.opened).toHaveLength(reads);
        }
      }
    }
    expect(detail().textContent).toContain('Agent 原输出');
    await select('execution:model:part:input');
    await click('用户上下文 · 2');
    expect(detail().textContent).toContain('第二条用户上下文');
    await h.setState({ ...h.state(), selectedObservationId: f.input.eventId });
    expect(detail().textContent).toContain('首次请求用户原文');
    expect(detail().textContent).not.toContain('首次请求第二条上下文');
    expect(detail().textContent).not.toContain('第二条用户上下文');
    expect(
      detail()
        .querySelectorAll('[data-slot="accordion-trigger"]')[0]!
        .getAttribute('aria-expanded'),
    ).toBe('true');
    expect(
      detail()
        .querySelectorAll('[data-slot="accordion-trigger"]')[1]!
        .getAttribute('aria-expanded'),
    ).toBe('false');
    expect(h.opened.at(-1)!.map((material) => [material.eventId, material.contentVersion])).toEqual(
      [[f.input.eventId, 'input-version']],
    );
    const reads = h.opened.length;
    await click('用户上下文 · 2');
    expect(detail().textContent).toContain('首次请求第二条上下文');
    expect(h.opened).toHaveLength(reads);
    expect(JSON.stringify(f.events)).toBe(original);
    expect(f.events.some((event) => event.kind === 'message')).toBe(false);
  });

  test('request dots keep record rows stable and open exact current, historical and child request information', async () => {
    const f = facts();
    if (f.retry.kind !== 'model') throw Error('expected original Model output');
    f.retry.attributes.usage = {
      inputTokens: '8086',
      outputTokens: '320',
      cachedInputTokens: '0',
      totalTokens: '8406',
    };
    for (const event of f.events) {
      event.runOriginStoreId = 'store';
      if (event.executionId) event.executionOriginStoreId = 'store';
      if (event.parentExecutionId) event.parentExecutionOriginStoreId = 'store';
      event.occurredAt = Number(event.sequence) * 100;
    }
    const planned = f.events.find(
      (event) => event.executionId === 'retry' && event.phase === 'planned',
    )!;
    planned.evidenceRefs.push(material('dot-retry-input', 'model_input'));
    const carrier = f.events.find((event) => event.kind === 'job')!;
    if (carrier.kind !== 'job') throw Error('expected original carrier');
    carrier.attributes.display = {
      kind: 'task',
      targetSessionId: 'child',
      targetRunId: 'child-run',
    };
    const make = (n: number, values: Record<string, unknown>): TrajectoryEvent =>
      trajectoryEventSchema.parse({
        ...f.retry,
        sequence: String(n),
        origin: { storeId: 'store', cursor: String(n) },
        eventId: `te_${n.toString(16).padStart(64, '0')}`,
        sourceRecordRevision: String(n),
        occurredAt: n * 100,
        parentExecutionId: undefined,
        parentExecutionOriginStoreId: undefined,
        ...values,
      });
    const secondInput = make(20, {
      executionId: 'next-model',
      phase: 'planned',
      recordedStatus: 'planned',
      attributes: { definitionId: 'respond' },
      evidenceRefs: [material('dot-second-input', 'model_input')],
    });
    const secondOutput = make(21, {
      executionId: 'next-model',
      attributes: { definitionId: 'respond' },
      evidenceRefs: [material('dot-second-output', 'model_output')],
    });
    f.events.push(secondInput, secondOutput);
    const childRun = make(16, {
      kind: 'run',
      sessionId: 'child',
      runId: 'child-run',
      executionId: undefined,
      attributes: {},
      evidenceRefs: [],
    });
    const childInput = make(17, {
      sessionId: 'child',
      runId: 'child-run',
      executionId: 'child-model',
      phase: 'planned',
      recordedStatus: 'planned',
      attributes: { definitionId: 'respond' },
      evidenceRefs: [material('dot-child-input', 'model_input')],
    });
    const childOutput = make(18, {
      sessionId: 'child',
      runId: 'child-run',
      executionId: 'child-model',
      attributes: { definitionId: 'respond' },
      evidenceRefs: [material('dot-child-output', 'model_output')],
    });
    const h = harness(f.events, '21', [
      {
        parentNodeId: 'execution:carrier',
        projection: projectTrajectory([childRun, childInput, childOutput], {
          atCursor: '21',
          completePrefix: true,
        }),
      },
    ]);
    const input = (label: string, family?: string) => ({
      request: {
        modelId: 'opaque-binding',
        messages: [
          { role: 'system', content: `${label} system` },
          { role: 'user', content: `${label} user` },
        ],
        tools: [],
      },
      metadata: {
        adapter: {
          availability: 'available',
          provider: family
            ? { availability: 'available', family, modelId: `${label}-actual-model` }
            : { availability: 'unavailable' },
        },
      },
    });
    h.values.set('input', input('initial', 'initial-provider'));
    h.values.set('dot-retry-input', input('retry', 'retry-provider'));
    h.values.set('dot-second-input', input('second'));
    h.values.set('dot-child-input', input('child', 'child-provider'));
    for (const [id, label] of [
      ['prefix', 'initial'],
      ['retry-result', 'retry'],
      ['dot-second-output', 'second'],
      ['dot-child-output', 'child'],
    ])
      h.values.set(id!, {
        content: `${label} output`,
        reasoning: `${label} thought`,
        toolCalls: [],
        complete: id !== 'prefix',
      });
    const original = JSON.stringify(f.events);
    await h.render();
    const markers = () => [
      ...document.querySelectorAll<HTMLButtonElement>('.trajectory-request-marker'),
    ];
    const marker = (owner: string) =>
      document.querySelector<HTMLButtonElement>(
        `.trajectory-request-marker[data-request-owner="${owner}"]`,
      )!;
    const requestDetail = () => document.querySelector<HTMLElement>('[aria-label="模型请求详情"]')!;
    const requestTabs = () =>
      [...requestDetail().querySelectorAll('[role="tab"]')].map((item) => item.textContent);
    expect(markers().map((button) => button.dataset.requestOwner)).toEqual([
      'execution:model',
      'execution:next-model',
    ]);
    expect(
      marker('execution:model')
        .closest('[data-trajectory-row]')
        ?.getAttribute('data-trajectory-row'),
    ).toBe(thinkingId);
    const viewport = document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!;
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 2000 });
    await act(() => {
      viewport.scrollTop = 83;
      viewport.dispatchEvent(new dom.window.Event('scroll', { bubbles: true }));
    });
    const rows = () =>
      [...document.querySelectorAll<HTMLElement>('[data-trajectory-row]')].map((row) => [
        row.dataset.trajectoryRow,
        row.dataset.trajectoryParent,
        row.dataset.depth,
      ]);
    const before = rows();
    await act(() => marker('execution:model').click());
    expect(h.state().selectedNodeId).toBe('execution:model');
    expect(h.state().selectedRequestId).toBe('execution:model');
    expect(h.state().requestTab).toBe('overview');
    expect(requestTabs()).toEqual(['概述', '选项', '用量', '计时']);
    expect(detail()).toBeNull();
    expect(requestDetail().querySelector('[aria-label="关闭请求详情"]')).not.toBeNull();
    expect(h.opened.at(-1)!.map((view) => view.evidenceId)).toEqual([
      'dot-retry-input',
      'retry-result',
    ]);
    expect(requestDetail().textContent).toContain('retry-provider');
    expect(requestDetail().textContent).toContain('retry-actual-model');
    expect(requestDetail().textContent).toContain('已完成');
    await tab('选项');
    expect(h.state().requestTab).toBe('options');
    expect(h.opened.at(-1)!.map((view) => view.evidenceId)).toEqual(['dot-retry-input']);
    const metadataReads = h.opened.length;
    await tab('用量');
    expect(h.state().requestTab).toBe('usage');
    expect(requestDetail().textContent).toContain('8086');
    expect(requestDetail().textContent).toContain('8406');
    expect([...requestDetail().querySelectorAll('dd')].map((item) => item.textContent)).toContain(
      '0',
    );
    expect(h.opened).toHaveLength(metadataReads);
    await h.setState({ ...h.state(), detailScrollTop: 37 });
    await h.render(true);
    expect(h.state().selectedRequestId).toBe('execution:model');
    expect(h.state().selectedNodeId).toBe('execution:model');
    expect(h.state().requestTab).toBe('usage');
    expect(requestDetail()).toBeNull();
    expect(
      document.querySelector('[data-slot="spinner"][aria-label="正在读取所选记录"]'),
    ).not.toBeNull();
    await h.render();
    expect(requestTabs()).toEqual(['概述', '选项', '用量', '计时']);
    expect(requestDetail().textContent).toContain('8086');
    expect(
      requestDetail().querySelector<HTMLElement>('[aria-label="请求详情正文"]')!.scrollTop,
    ).toBe(37);
    expect(h.opened).toHaveLength(metadataReads);
    await tab('计时');
    expect(h.state().requestTab).toBe('timing');
    expect(h.opened).toHaveLength(metadataReads);
    expect(requestDetail().textContent).toContain('已记录请求区间');
    expect(requestDetail().textContent).toContain('100 毫秒');
    await tab('概述');
    await h.render(false, true);
    expect(requestDetail().textContent).not.toContain('FUTURE MATERIAL');
    const unavailableCalls = [...requestDetail().querySelectorAll('dt')].find(
      (item) => item.textContent === '发起工具请求',
    )?.nextElementSibling?.textContent;
    expect(unavailableCalls).not.toBe('0');
    expect(unavailableCalls).toMatch(/读取|未保存/u);
    await h.render();
    expect(rows()).toEqual(before);
    expect(document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!.scrollTop).toBe(83);
    await act(() =>
      requestDetail()
        .querySelector<HTMLElement>('details.trajectory-request-retries > summary')!
        .click(),
    );
    const firstAttempt = [
      ...requestDetail().querySelectorAll<HTMLButtonElement>(
        'details.trajectory-request-retries button',
      ),
    ].find((button) => button.textContent?.startsWith('首次请求'))!;
    expect(firstAttempt).toBeDefined();
    await act(() => firstAttempt.click());
    expect(h.state().selectedObservationId).toBe(f.failed.eventId);
    expect(
      h.opened.at(-1)!.map((view) => [view.eventId, view.evidenceId, view.contentVersion]),
    ).toEqual([
      [f.input.eventId, 'input', 'input-version'],
      [f.failed.eventId, 'prefix', 'prefix-v1'],
    ]);
    expect(requestDetail().textContent).toContain('initial-provider');
    expect(requestDetail().textContent).not.toContain('retry-provider');
    await tab('用量');
    const historicalReads = h.opened.length;
    expect(requestDetail().textContent).toContain('未记录');
    await act(() => marker('execution:model').click());
    expect(h.state().selectedObservationId).toBe(f.failed.eventId);
    expect(h.state().requestTab).toBe('usage');
    expect(h.opened).toHaveLength(historicalReads);
    await tab('计时');
    expect(requestDetail().textContent).toContain('200 毫秒');
    expect(h.opened).toHaveLength(historicalReads);
    await tab('概述');
    expect(requestDetail().textContent).toContain('initial-actual-model');
    await select('execution:model:part:system');
    expect(h.state().selectedRequestId).toBeNull();
    expect(requestDetail()).toBeNull();
    expect(detail().textContent).toContain('retry system');
    expect(detail().textContent).not.toContain('second system');
    expect(h.opened.at(-1)!.map((view) => view.evidenceId)).toEqual(['dot-retry-input']);
    await act(() => marker('execution:model').click());
    await h.setState({ ...h.state(), selectedObservationId: f.failed.eventId });
    await act(() => marker('execution:next-model').click());
    expect(h.state().selectedNodeId).toBe('execution:next-model');
    expect(h.state().selectedRequestId).toBe('execution:next-model');
    expect(h.state().selectedObservationId).toBeNull();
    expect(h.state().requestTab).toBe('overview');
    expect(h.opened.at(-1)!.map((view) => view.evidenceId)).toEqual([
      'dot-second-input',
      'dot-second-output',
    ]);
    expect(requestDetail().textContent).not.toContain('retry-provider');
    await tab('用量');
    const unknownReads = h.opened.length;
    expect(requestDetail().textContent).toContain('未记录');
    await act(() => marker('execution:next-model').click());
    expect(h.opened).toHaveLength(unknownReads);
    await click('关闭请求详情');
    expect(requestDetail()).toBeNull();
    expect(marker('execution:next-model').getAttribute('aria-pressed')).toBe('false');
    expect(document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!.scrollTop).toBe(83);
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
    expect(document.activeElement).toBe(marker('execution:next-model'));
    await select(thinkingId);
    assertThoughtOnly();
    await click('关闭节点详情');
    expect(rows()).toEqual(before);
    await openMenu('筛选轨迹');
    await checkbox('思考');
    expect(markers()).toHaveLength(0);
    expect(node('execution:tool')).toBeDefined();
    await clearFilters();
    expect(markers()).toHaveLength(2);
    await act(() =>
      node('execution:carrier')
        .querySelector<HTMLButtonElement>('.trajectory-node-collapse')!
        .click(),
    );
    const childMarker = markers().find((button) =>
      button.dataset.requestOwner?.endsWith('execution:child-model'),
    );
    expect(childMarker).toBeDefined();
    expect(markers()).toHaveLength(3);
    expect(
      childMarker!.closest('[data-trajectory-row]')?.getAttribute('data-trajectory-parent'),
    ).not.toBe('run:run');
    await act(() => childMarker!.click());
    expect(h.state().selectedNodeId).toBe(childMarker!.dataset.requestOwner);
    expect(h.state().selectedRequestId).toBe(childMarker!.dataset.requestOwner);
    expect(h.state().selectedRelatedScope?.sessionId).toBe('child');
    expect(h.state().selectedRelatedScope?.runId).toBe('child-run');
    expect(h.opened.at(-1)!.map((view) => [view.eventId, view.evidenceId])).toEqual([
      [childInput.eventId, 'dot-child-input'],
      [childOutput.eventId, 'dot-child-output'],
    ]);
    expect(requestDetail().textContent).toContain('child-provider');
    expect(requestDetail().textContent).not.toContain('retry-provider');
    for (const row of before) expect(rows()).toContainEqual(row);
    expect(JSON.stringify(f.events)).toBe(original);
  });

  test('restored child selections request only a currently proven carrier and wait through missing parent facts', async () => {
    const f = facts();
    const carrier = f.events.find((event) => event.kind === 'job')!;
    carrier.executionOriginStoreId = 'store';
    if (carrier.kind === 'job')
      carrier.attributes.display = {
        kind: 'task',
        targetSessionId: 'child',
        targetRunId: 'child-run',
      };
    const h = harness(f.events);
    await h.render();
    const retained = {
      nodeId: 'related-child-tool',
      parentNodeId: 'execution:carrier',
      sessionId: 'child',
      runId: 'child-run',
    };
    await h.setState({
      ...h.state(),
      detailOpen: true,
      selectedNodeId: retained.nodeId,
      selectedRelatedScope: retained,
      collapsedNodeIds: ['execution:carrier'],
    });
    expect(h.relatedTargets.at(-1)).toEqual([
      {
        parentNodeId: retained.parentNodeId,
        sessionId: retained.sessionId,
        runId: retained.runId,
        carrierExecutionId: carrier.executionId,
      },
    ]);
    await h.render(true);
    expect(h.relatedTargets.at(-1)).toEqual([]);
    expect(h.state().selectedRelatedScope).toEqual(retained);
    await h.render();
    expect(h.relatedTargets.at(-1)).toHaveLength(1);
    await h.setState({
      ...h.state(),
      selectedRelatedScope: { ...retained, sessionId: 'old-child-session' },
    });
    expect(h.relatedTargets.at(-1)).toEqual([]);
    expect(h.opened).toHaveLength(0);
  });

  test('ordinary Agent phases are sibling leaves while the proven child Agent alone expands a nested loop', async () => {
    const f = facts();
    f.events.push(
      trajectoryEventSchema.parse({
        ...f.tool,
        sequence: '20',
        eventId: `te_${'8'.repeat(64)}`,
        kind: 'model',
        executionId: 'compression',
        parentExecutionId: 'retry',
        attributes: {
          definitionId: 'compress',
          compressionId: 'cmp-flat',
          compressionTrigger: 'automatic',
        },
        evidenceRefs: [],
      }),
    );
    for (const [offset, role] of ['user', 'assistant'].entries())
      f.events.push(
        trajectoryEventSchema.parse({
          ...f.tool,
          sequence: String(21 + offset),
          eventId: `te_${String(6 + offset).repeat(64)}`,
          kind: 'message',
          executionId: role === 'assistant' ? 'retry' : undefined,
          parentExecutionId: undefined,
          attributes: {
            messageId: `flat-${role}`,
            role,
            messageSeq: String(21 + offset),
            revision: '1',
            status: 'complete',
          },
          evidenceRefs: [material(`flat-${role}`, 'message')],
        }),
      );
    f.events = f.events.map((event) => ({
      ...event,
      sequence: String(Number(event.sequence) * 10),
      origin: { ...event.origin, cursor: String(Number(event.sequence) * 10) },
    }));
    const carrier = f.events.find((event) => event.kind === 'job')!;
    carrier.executionOriginStoreId = 'store';
    if (carrier.kind !== 'job') throw Error('expected carrier');
    carrier.attributes.display = {
      kind: 'task',
      targetSessionId: 'child',
      targetRunId: 'child-run',
    };
    const child = ['run', 'tool'].map((kind, index) =>
      trajectoryEventSchema.parse({
        ...carrier,
        sequence: String(111 + index),
        origin: { storeId: 'store', cursor: String(111 + index) },
        eventId: `te_${'9'.repeat(63)}${index}`,
        sessionId: 'child',
        runId: 'child-run',
        runOriginStoreId: 'store',
        kind,
        executionId: index ? 'child-tool' : undefined,
        parentExecutionId: undefined,
        attributes: index ? { definitionId: 'child_work' } : {},
        evidenceRefs: [],
      }),
    );
    const original = JSON.stringify(f.events),
      upper = f.events.at(-1)!.sequence;
    const h = harness(f.events, upper, [
      {
        parentNodeId: 'execution:carrier',
        projection: projectTrajectory(child, { atCursor: upper, completePrefix: true }),
      },
    ]);
    await h.render();
    expect(document.body.textContent).not.toContain('决策步骤');
    expect(node('run:run').querySelector('.trajectory-run-count')).toBeNull();
    for (const id of [
      thinkingId,
      'execution:tool',
      'interaction:approval',
      'execution:compression',
      'message:flat-user',
      'message:flat-assistant',
    ]) {
      expect(node(id).dataset.trajectoryParent).toBe('run:run');
      expect(Number(node(id).dataset.depth)).toBe(Number(node('run:run').dataset.depth) + 1);
      expect(node(id).querySelector('.trajectory-node-collapse')).toBeNull();
      expect(node(id).closest('tr')!.hasAttribute('aria-expanded')).toBe(false);
    }
    const findChild = () =>
      [...document.querySelectorAll<HTMLElement>('[data-trajectory-node]')].find((item) =>
        item.dataset.trajectoryNode?.endsWith('execution:child-tool'),
      );
    expect(findChild()).toBeUndefined();
    const expand = node('execution:carrier').querySelector<HTMLButtonElement>(
      '.trajectory-node-collapse',
    )!;
    expect(expand).not.toBeNull();
    await act(() => expand.click());
    expect(node('run:run').querySelector('.trajectory-run-count')).toBeNull();
    const childTool = findChild();
    expect(childTool).toBeDefined();
    const childRun = [...document.querySelectorAll<HTMLElement>('[data-trajectory-node]')].find(
      (item) => item.dataset.trajectoryNode?.endsWith('run:child-run'),
    )!;
    expect(childRun.dataset.trajectoryParent).toBe('execution:carrier');
    expect(childTool!.dataset.trajectoryParent).toBe(childRun.dataset.trajectoryRow);
    expect(Number(childTool!.dataset.depth)).toBeGreaterThan(
      Number(node('execution:tool').dataset.depth),
    );
    expect(childTool!.querySelector('.trajectory-node-collapse')).toBeNull();
    await act(() =>
      node('execution:carrier')
        .querySelector<HTMLButtonElement>('.trajectory-node-collapse')!
        .click(),
    );
    expect(findChild()).toBeUndefined();
    expect(node('execution:tool')).toBeDefined();
    expect(node('run:run').querySelector('.trajectory-run-count')).toBeNull();
    expect(node('execution:carrier').querySelector('.trajectory-row-secondary')?.textContent).toBe(
      '内部：1 个工具操作',
    );
    expect(JSON.stringify(f.events)).toBe(original);
  });

  test('retained Model selection and timeline navigation resolve to the thinking stage without restoring a decision wrapper', async () => {
    const f = facts(),
      h = harness(f.events);
    await h.render();
    await h.setState({
      ...h.state(),
      selectedNodeId: 'execution:model',
      detailOpen: true,
      workbenchTab: 'preview',
    });
    assertThoughtOnly();
    expect(detail().textContent).toContain('EXACT retry-result-version');
    expect(document.querySelector('[data-trajectory-row="execution:model"]')).toBeNull();
    expect(
      node(thinkingId).querySelector('.trajectory-node-select')!.getAttribute('aria-pressed'),
    ).toBe('true');
    const restoredReads = h.opened.length;
    await h.setState({ ...h.state(), workbenchTab: 'request_info' });
    assertThoughtOnly();
    expect(document.querySelector('[aria-label="模型请求详情"]')).toBeNull();
    expect(detail().textContent).toContain('EXACT retry-result-version');
    expect(h.opened).toHaveLength(restoredReads);
    await select('execution:tool');
    const marker = document.querySelector<HTMLButtonElement>(
      '[data-trajectory-marker="execution:model"]',
    )!;
    expect(marker).not.toBeNull();
    await act(() => marker.click());
    expect(h.state().selectedNodeId).toBe(thinkingId);
    assertThoughtOnly();
    expect(detail().textContent).toContain('EXACT retry-result-version');
    expect(document.body.textContent).not.toContain('决策步骤');
    expect(marker.getAttribute('aria-pressed')).toBe('true');
    await click('关闭节点详情');
    expect(marker.getAttribute('aria-pressed')).toBe('false');
    expect(node(thinkingId).classList.contains('trajectory-node-selected')).toBe(false);
  });

  test('retained Model folding aliases and expansion state preserve flat phases, selected material and child choices', async () => {
    const f = facts(),
      h = harness(f.events);
    await h.render();
    expect(document.body.textContent).not.toContain('项匹配');
    expect(document.body.textContent).not.toContain('固定上界');
    expect(document.body.textContent?.match(/找到 \d+ 项/g) ?? []).toEqual([]);
    await select(thinkingId);
    const reads = h.opened.length;
    const parts = ['input', 'reply'].map((part) => `execution:model:part:${part}`);
    const assertPhases = (visible: boolean) => {
      expect(node('execution:model:part:system').dataset.trajectoryParent).toBe('session');
      for (const id of parts) {
        const row = document.querySelector<HTMLElement>(`[data-trajectory-row="${id}"]`);
        if (!visible) {
          expect(row).toBeNull();
          continue;
        }
        expect(row).not.toBeNull();
        expect(row!.dataset.trajectoryParent).toBe('run:run');
        expect(row!.dataset.depth).toBe(node(thinkingId).dataset.depth);
        expect(row!.querySelector('.trajectory-node-collapse')).toBeNull();
      }
      expect(node(thinkingId).querySelector('.trajectory-node-collapse')).toBeNull();
      expect(document.querySelector('[data-trajectory-row="execution:model"]')).toBeNull();
      expect(document.body.textContent).not.toContain('决策步骤');
      expect(node('execution:tool')).toBeDefined();
      expect(detail().textContent).toContain('EXACT retry-result-version');
    };
    for (const alias of ['execution:model', 'execution:retry', thinkingId]) {
      await h.setState({
        ...h.state(),
        expansion: { rounds: true, calls: false, subcalls: false },
        collapsedNodeIds: [alias, 'execution:carrier'],
        expandedNodeIds: [],
      });
      assertPhases(false);
      await h.setState({
        ...h.state(),
        expansion: { ...h.state().expansion!, calls: true },
      });
      assertPhases(false);
      expect(h.state().collapsedNodeIds).toContain(alias);
      expect(h.state().collapsedNodeIds).toContain('execution:carrier');
      await h.setState({ ...h.state(), collapsedNodeIds: ['execution:carrier'] });
      assertPhases(true);
      await h.setState({
        ...h.state(),
        expansion: { rounds: true, calls: false, subcalls: false },
        collapsedNodeIds: ['execution:carrier'],
        expandedNodeIds: [alias],
      });
      assertPhases(true);
      await h.setState({ ...h.state(), expandedNodeIds: [] });
      assertPhases(false);
      expect(h.state().collapsedNodeIds).toContain('execution:carrier');
      await h.setState({
        ...h.state(),
        expansion: { ...h.state().expansion!, calls: true },
      });
      assertPhases(true);
    }
    expect(h.opened).toHaveLength(reads);
    expect(h.state().selectedNodeId).toBe(thinkingId);
  });

  test('workbench opens metadata first, preserves original parentage and exposes typed tabs without lifecycle UI', async () => {
    const f = facts(),
      h = harness(f.events);
    await h.render();
    expect(document.querySelector('[aria-label="选中节点详情"]')).toBeNull();
    expect(h.opened).toHaveLength(0);
    expect(document.querySelector('[role="treegrid"]')).not.toBeNull();
    expect(node('execution:tool').dataset.trajectoryParent).toBe('run:run');
    expect(node('interaction:approval').dataset.trajectoryParent).toBe('run:run');
    const originalTree = buildTrajectoryTree(
      projectTrajectory(f.events, { atCursor: f.events.at(-1)!.sequence }),
      [],
    );
    expect(originalTree.byId.get('execution:tool')!.parentId).toBe('execution:retry');
    expect(originalTree.byId.get('interaction:approval')!.parentId).toBe('execution:tool');
    await select(thinkingId);
    assertThoughtOnly();
    expect(h.opened).toHaveLength(1);
    await tab('思考');
    expect(detail().textContent).toContain('EXACT retry-result-version');
    expect(h.opened.at(-1)!.map((value) => value.eventId)).toEqual([f.retry.eventId]);
    expect(document.querySelectorAll('[data-trajectory-row="execution:retry"]')).toHaveLength(0);
    expect(f.tool.parentExecutionId).toBe('retry');
    expect(document.querySelector('[role="tab"][data-value="lifecycle"]')).toBeNull();
    expect(
      [...document.querySelectorAll('[role="tab"]')].some(
        (value) => value.textContent === '生命周期',
      ),
    ).toBe(false);
    await select('execution:tool');
    expect(tabLabels()).toEqual(['概述', '参数', '结果']);
    expect(h.state().workbenchTab).toBe('overview');
    const recordInfo = [...detail().querySelectorAll('details')].find(
      (item) => item.querySelector('summary')?.textContent === '记录信息',
    );
    expect(recordInfo).toBeUndefined();
    assertCleanDetailChrome();
    await tab('参数');
    expect(detail().textContent).toContain('未封存该次执行请求 JSON');
    await tab('结果');
    expect(detail().textContent).toContain('EXACT tool-result-version');
    assertCleanDetailChrome();
    expect(detail().querySelector('[aria-label="轨迹证据"]')?.getAttribute('title')).toBe(
      '材料版本：tool-result-version',
    );
    await select('execution:carrier');
    expect(tabLabels()).toEqual(['概述', '预览']);
    expect(h.state().workbenchTab).toBe('overview');
    await all();
    await select(`event:${f.unknown.eventId}`);
    assertCleanDetailChrome();
    expect(node(`event:${f.unknown.eventId}`).textContent).toContain('未识别事件');
    expect(h.state().selectedObservationId).toBe(f.unknown.eventId);
    expect(tabLabels()).toEqual(['概述']);
  });

  test('tool parameters preserve null, arrays and empty objects, typed shell output remains read only', async () => {
    const f = facts();
    f.events
      .find((event) => event.kind === 'tool' && event.phase === 'planned')!
      .evidenceRefs.push(material('params', 'tool_input'));
    const h = harness(f.events);
    h.values.set('params', null);
    h.values.set('tool-result', {
      outcome: 'succeeded',
      content: 'original receipt',
      presentation: {
        kind: 'shell',
        operation: 'launch',
        accepted: true,
        stdout: 'original stdout',
        stderr: 'original stderr',
        exitCode: 0,
        output: [
          { sequence: '1', throughSequence: '2', stream: 'gap', content: '', droppedBytes: '9' },
        ],
      },
    });
    await h.render();
    await select('execution:tool');
    await tab('参数');
    expect(detail().querySelector('pre')!.textContent).toBe('null');
    await tab('结果');
    expect(detail().textContent).toContain('original stdout');
    expect(detail().textContent).toContain('输出缺失');
    expect(detail().textContent).toContain('接纳回执不表示后台任务已经完成');
    expect(
      [...detail().querySelectorAll('button')].some((button) =>
        /执行|批准|重跑/.test(button.textContent ?? ''),
      ),
    ).toBe(false);
    await tab('参数');
    expect(detail().querySelector('pre')!.textContent).toBe('null');
    expect(h.opened.at(-1)!.some((view) => view.kind === 'tool_input')).toBe(true);
    expect(h.opened.at(-1)!.every((view) => view.kind === 'tool_input')).toBe(true);
    h.values.set('params', []);
    await tab('结果');
    await tab('参数');
    expect(detail().querySelector('pre')!.textContent).toBe('[]');
    h.values.set('params', {});
    await tab('概述');
    await tab('参数');
    expect(detail().querySelector('pre')!.textContent).toBe('{}');
  });

  test('filters use AND, empty sets remain empty, excluded selection retains its exact version and material', async () => {
    const f = facts(),
      h = harness(f.events);
    await h.render();
    await select(thinkingId);
    await tab('思考');
    const reads = h.opened.length;
    await openMenu('筛选轨迹');
    await checkbox('思考');
    expect(h.state().filters!.types).not.toContain('model');
    expect(document.body.textContent?.match(/找到 \d+ 项/g)).toHaveLength(1);
    expect(node('run:run').querySelector('.trajectory-run-count')).toBeNull();
    expect(document.querySelector(`[data-trajectory-row="${thinkingId}"]`)).toBeNull();
    expect(document.querySelector('[data-trajectory-row="execution:model"]')).toBeNull();
    expect(detail().textContent).not.toContain('此记录不在当前筛选结果中');
    expect(detail().textContent).toContain('EXACT retry-result-version');
    expect(h.opened).toHaveLength(reads);
    expect(document.querySelector('[aria-label="当前筛选"]')).toBeNull();
    await clearFilters();
    expect(node(thinkingId)).toBeDefined();
    expect(node('run:run').querySelector('.trajectory-run-count')).toBeNull();
    expect(h.opened).toHaveLength(reads);
    expect(h.state().selectedNodeId).toBe(thinkingId);
    const viewport = document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!;
    await act(() => {
      viewport.scrollTop = 83;
      viewport.dispatchEvent(new dom.window.Event('scroll', { bubbles: true }));
    });
    const selectedObservation = h.state().selectedObservationId;
    for (const previous of [
      { duration: 'observed_ge_1s', runKeys: [], subcalls: 'child' },
      { duration: 'observed_ge_5s', runKeys: ['missing-run'], subcalls: 'root' },
      { duration: 'unknown', runKeys: [], subcalls: 'child' },
    ] as const) {
      await h.setState({ ...h.state(), filters: { ...h.state().filters!, ...previous } });
      expect(node(thinkingId)).toBeDefined();
      expect(node('execution:tool')).toBeDefined();
      expect(node('execution:carrier')).toBeDefined();
      expect(document.body.textContent).not.toContain('没有匹配记录');
      expect(document.querySelector('[aria-label="当前筛选"]')).toBeNull();
      expect(document.body.textContent?.match(/找到 \d+ 项/g) ?? []).toEqual([]);
      expect(h.state().selectedNodeId).toBe(thinkingId);
      expect(h.state().selectedObservationId).toBe(selectedObservation);
      expect(h.state().workbenchTab).toBe('thinking');
      expect(detail().textContent).toContain('EXACT retry-result-version');
      expect(viewport.scrollTop).toBe(83);
      expect(h.opened).toHaveLength(reads);
    }
    await openMenu('筛选轨迹');
    expect(
      [...document.querySelectorAll('[role="menuitemcheckbox"]')].map((item) => item.textContent),
    ).toEqual(['消息', '思考', '工具', '自动压缩', '审批', '子 Agent']);
    await checkbox('思考');
    expect(h.state().filters!.duration).toBe('all');
    expect(h.state().filters!.runKeys).toBeNull();
    expect(h.state().filters!.subcalls).toBe('all');
    expect(h.state().filters!.types).not.toContain('model');
    absent(thinkingId);
    const search = document.querySelector<HTMLInputElement>('[aria-label="搜索元数据"]')!;
    await act(() => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
        search,
        'not-present',
      );
      search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    // React's controlled input behavior is additionally covered through the public pure filter state.
    await h.setState({
      ...h.state(),
      filters: { ...h.state().filters!, metadataQuery: 'not-present' },
    });
    expect(document.body.textContent).toContain('没有匹配记录');
    expect(document.body.textContent?.match(/找到 0 项/g)).toHaveLength(1);
    expect(h.state().filters!.types).not.toContain('model');
    expect(detail().textContent).toContain('EXACT retry-result-version');
    expect(h.opened).toHaveLength(reads);
    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new dom.window.Event('scroll', { bubbles: true }));
    });
    expect(h.state().readingAnchor.scrollTop).toBe(83);
    await clearFilters();
    expect(viewport.scrollTop).toBe(83);
    expect(node(thinkingId)).toBeDefined();
    expect(h.state().selectedNodeId).toBe(thinkingId);
    expect(h.state().selectedObservationId).toBe(selectedObservation);
    expect(h.state().workbenchTab).toBe('thinking');
    expect(h.opened).toHaveLength(reads);
  });

  test('tool and child Agent menu choices are independent and preserve the selected exact tool result', async () => {
    const f = facts(),
      h = harness(f.events);
    await h.render();
    for (const label of ['轮次', '调用', '子调用'])
      expect(document.querySelector(`button[aria-label="${label}"]`)).toBeNull();
    const legacyFilters = { ...h.state().filters! };
    delete legacyFilters.childAgents;
    await h.setState({ ...h.state(), filters: legacyFilters });
    expect(h.state().filters?.childAgents).toBeUndefined();
    expect(node('execution:tool')).toBeDefined();
    expect(node('execution:carrier')).toBeDefined();
    await select('execution:tool');
    await tab('结果');
    const reads = h.opened.length;
    const originalMaterial = detail().textContent;
    await openMenu('筛选轨迹');
    await checkbox('子 Agent');
    expect(h.state().filters?.childAgents).toBe(false);
    expect(h.state().filters?.types).toContain('tool');
    expect(node('execution:tool')).toBeDefined();
    absent('execution:carrier');
    expect(detail().textContent).toBe(originalMaterial);
    expect(h.opened).toHaveLength(reads);
    await openMenu('筛选轨迹');
    await checkbox('子 Agent');
    expect(h.state().filters?.childAgents).toBe(true);
    await openMenu('筛选轨迹');
    await checkbox('工具');
    expect(h.state().filters?.types).not.toContain('tool');
    expect(h.state().filters?.childAgents).toBe(true);
    absent('execution:tool');
    expect(node('execution:carrier')).toBeDefined();
    expect(detail().textContent).not.toContain('此记录不在当前筛选结果中');
    expect(detail().textContent).toContain('EXACT tool-result-version');
    expect(h.state().selectedNodeId).toBe('execution:tool');
    expect(h.state().workbenchTab).toBe('result');
    expect(h.opened).toHaveLength(reads);
    await openMenu('筛选轨迹');
    await checkbox('工具');
    expect(node('execution:tool')).toBeDefined();
    expect(node('execution:carrier')).toBeDefined();
    expect(h.opened).toHaveLength(reads);
  });

  test('historical cursor and observation versions reject future or foreign bodies across tab changes', async () => {
    const f = facts(),
      h = harness(f.events, f.prefix.sequence);
    h.values.set('prefix', {
      content: 'original prefix',
      reasoning: 'EXACT prefix-v1',
      complete: false,
    });
    await h.render();
    await select(thinkingId);
    assertThoughtOnly();
    expect(detail().textContent).toContain('此版本输出尚未完整结束。');
    expect(h.opened.at(-1)!.find((value) => value.kind === 'model_output')?.eventId).toBe(
      f.prefix.eventId,
    );
    await tab('思考');
    expect(detail().textContent).toContain('EXACT prefix-v1');
    expect(detail().textContent).not.toContain('失败');
    absent('execution:retry');
    await h.render(false, true);
    expect(detail().textContent).not.toContain('FUTURE MATERIAL');
    expect(
      detail().querySelector('[data-slot="spinner"][aria-label="正在读取原版本材料"]'),
    ).not.toBeNull();
    await h.render();
    const requestMarker = document.querySelector<HTMLButtonElement>(
      '.trajectory-request-marker[data-request-owner="execution:model"]',
    )!;
    expect(requestMarker).not.toBeNull();
    await act(() => requestMarker.click());
    expect(
      h.opened.at(-1)!.map((value) => [value.eventId, value.evidenceId, value.contentVersion]),
    ).toEqual([
      [f.input.eventId, 'input', 'input-version'],
      [f.prefix.eventId, 'prefix', 'prefix-v1'],
    ]);
    await h.setState({ ...h.state(), selectedObservationId: f.input.eventId });
    await tab('选项');
    expect(h.opened.at(-1)!.map((value) => value.evidenceId)).toEqual(['input']);
    const requestDetail = document.querySelector<HTMLElement>('[aria-label="模型请求详情"]')!;
    expect(requestDetail.textContent).not.toContain('EXACT prefix-v1');
    expect(h.opened.at(-1)!.map((value) => value.eventId)).toEqual([f.input.eventId]);
    expect(
      [...requestDetail.querySelectorAll('[role="tab"]')].map((item) => item.textContent),
    ).toEqual(['概述', '选项', '用量', '计时']);
    expect(requestDetail.textContent).not.toContain('EXACT retry-result');
    const reads = h.opened.length;
    await h.setState({ ...h.state(), selectedObservationId: f.retry.eventId });
    expect(requestDetail.textContent).not.toContain('EXACT retry-result');
    expect(h.opened).toHaveLength(reads);
  });

  test('folding and keyboard navigation preserve selected details and restore retained list reading state', async () => {
    const f = facts(),
      sequence = String(f.events.length + 1),
      prompt = trajectoryEventSchema.parse({
        ...f.run,
        kind: 'message',
        phase: 'completed',
        eventId: `te_${Number(sequence).toString(16).padStart(64, '0')}`,
        origin: { storeId: 'store', cursor: sequence },
        sequence,
        sourceRecordRevision: sequence,
        attributes: {
          messageId: 'turn-question',
          role: 'user',
          messageSeq: '1',
          revision: '1',
          status: 'complete',
          display: { kind: 'message', title: '用户消息', summary: '这轮的问题' },
        },
      }),
      h = harness([...f.events, prompt]);
    await h.render();
    await select('execution:tool');
    await tab('结果');
    const reads = h.opened.length;
    expect(node('run:run').querySelector('.trajectory-run-count')).toBeNull();
    await click('折叠Turn 1');
    expect(node('run:run').querySelector('.trajectory-run-count')).toBeNull();
    absent('execution:tool');
    absent('message:turn-question');
    expect(node('run:run').textContent).toContain('这轮的问题');
    expect(node('execution:model:part:system').dataset.trajectoryParent).toBe('session');
    expect(detail().textContent).not.toContain('此记录当前被折叠');
    expect(detail().textContent).toContain('EXACT tool-result-version');
    expect(h.opened).toHaveLength(reads);
    await click('展开Turn 1');
    expect(node('message:turn-question').dataset.trajectoryParent).toBe('run:run');
    expect(node('run:run').textContent).not.toContain('这轮的问题');
    expect(node('run:run').querySelector('.trajectory-run-count')).toBeNull();
    const button =
      node('execution:tool').querySelector<HTMLButtonElement>('.trajectory-node-select')!;
    await act(() => {
      button.focus();
      button.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
      );
    });
    // Ordinary stages are leaves; Left moves directly to the containing Turn.
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
    expect((document.activeElement as HTMLElement).dataset.nodeId).toBe('run:run');
    const tree = document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!;
    await act(() => {
      tree.scrollTop = 190;
      tree.dispatchEvent(new dom.window.Event('scroll', { bubbles: true }));
    });
    expect(h.state().readingAnchor.scrollTop).toBe(190);
    await h.setState({ ...h.state(), detailScrollTop: 73, detailWidth: 46 });
    await h.remount();
    expect(h.state().selectedNodeId).toBe('execution:tool');
    expect(h.state().workbenchTab).toBe('result');
    expect(h.state().detailWidth).toBe(46);
    expect(document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!.scrollTop).toBe(190);
    expect(document.querySelector<HTMLElement>('[aria-label="详情正文"]')!.scrollTop).toBe(73);
  });

  test('folding a detail retains its original material, tab and reading position', async () => {
    const h = harness(facts().events);
    await h.render();
    await select('execution:tool');
    await tab('结果');
    await h.setState({ ...h.state(), detailScrollTop: 73 });
    const reads = h.opened.length;
    const toggle = () => detail().querySelector<HTMLButtonElement>('[aria-label="节点详情"]')!;
    const body = () => document.getElementById(toggle().getAttribute('aria-controls')!)!;
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(toggle().querySelector('svg')).not.toBeNull();

    await click('节点详情');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(body().hidden).toBe(true);
    expect(node('execution:tool').classList.contains('trajectory-node-selected')).toBe(true);
    expect(h.state().selectedNodeId).toBe('execution:tool');
    expect(h.state().workbenchTab).toBe('result');
    expect(document.activeElement).toBe(toggle());

    await click('节点详情');
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(body().hidden).toBe(false);
    expect(body().textContent).toContain('EXACT tool-result-version');
    expect(body().querySelector<HTMLElement>('[aria-label="详情正文"]')!.scrollTop).toBe(73);
    expect(h.opened).toHaveLength(reads);

    await click('节点详情');
    const workspace = document.querySelector<HTMLElement>('.trajectory-workspace')!;
    expect(workspace.dataset.detailLayout).toBe('stacked');
    await click('关闭节点详情');
    expect(detail()).toBeNull();
    expect(workspace.dataset.detailLayout).toBe('docked');
  });

  test('held initial and reopened reads preserve cached selection and legal tab without a false root flash', async () => {
    const f = facts(),
      h = harness(f.events);
    await h.render();
    await select('execution:tool');
    await tab('结果');
    await h.setState({ ...h.state(), detailScrollTop: 73 });
    await h.render(true);
    expect(
      document.querySelector('[data-slot="spinner"][aria-label="正在读取所选记录"]'),
    ).not.toBeNull();
    expect(document.body.textContent).not.toContain('全部事件');
    expect(detail()).toBeNull();
    await all();
    expect(h.state().selectedNodeId).toBe('execution:tool');
    expect(h.state().workbenchTab).toBe('result');
    await h.render();
    assertCleanDetailChrome();
    expect(node('execution:tool').textContent).toContain('read_file');
    expect(detail().textContent).toContain('EXACT tool-result-version');
    expect(h.state().detailScrollTop).toBe(73);
  });

  test('narrow details are stacked and keep the same selection, tab and material when docking again', async () => {
    const f = facts(),
      h = harness(f.events);
    await h.render();
    await select(thinkingId);
    await tab('思考');
    await act(() => detail().querySelector<HTMLButtonElement>('[role="tab"]')!.focus());
    const reads = h.opened.length;
    const workspace = document.querySelector<HTMLElement>('.trajectory-workspace')!;
    let width = 600;
    workspace.getBoundingClientRect = () => ({
      width,
      height: 500,
      top: 0,
      left: 0,
      right: width,
      bottom: 500,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    await act(() => TestResizeObserver.notify());
    expect(workspace.dataset.detailLayout).toBe('stacked');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(
      workspace.querySelector('[role="separator"][aria-label="调整轨迹详情高度"]'),
    ).not.toBeNull();
    expect(workspace.querySelector('[role="treegrid"]')).not.toBeNull();
    assertThoughtOnly();
    expect(detail().textContent).toContain('EXACT retry-result-version');
    expect(h.opened).toHaveLength(reads);
    width = 1100;
    await act(() => TestResizeObserver.notify());
    expect(workspace.dataset.detailLayout).toBe('docked');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(h.state().selectedNodeId).toBe(thinkingId);
    expect(h.state().workbenchTab).toBe('thinking');
    expect(h.opened).toHaveLength(reads);
    expect(
      document.querySelector('[role="separator"][aria-label="调整轨迹详情宽度"]'),
    ).not.toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
    expect((document.activeElement as HTMLElement).textContent).toBe('思考');
  });
}
