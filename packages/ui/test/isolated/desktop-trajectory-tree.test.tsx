import { expect, test } from 'bun:test';
import {
  projectTrajectory,
  type TrajectoryEvent,
  trajectoryEventSchema,
} from '@kite-ai/trajectory';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import {
  absent,
  all,
  assertCleanDetailChrome,
  buildTrajectoryTree,
  checkbox,
  click,
  detail,
  dom,
  facts,
  harness,
  initialTrajectoryViewState,
  integrity,
  material,
  node,
  openMenu,
  outputPresenceFacts,
  renderToStaticMarkup,
  select,
  TestResizeObserver,
  TrajectoryPanel,
  tab,
  tabLabels,
  thinkingId,
} from './desktop-trajectory-tree/fixture';
import { registerNavigationTests } from './desktop-trajectory-tree/navigation.cases';

registerNavigationTests();

test('automatic compression reports sealed same-basis adopted accounting without inventing unpublished after counts', async () => {
  const f = facts();
  const base = f.tool;
  const before = trajectoryEventSchema.parse({
    ...base,
    sequence: '20',
    eventId: `te_${'a'.repeat(64)}`,
    kind: 'model',
    executionId: 'compression-model',
    parentExecutionId: undefined,
    sourceEventType: 'model.completed',
    attributes: {
      definitionId: 'compress',
      compressionId: 'cmp',
      compressionTrigger: 'automatic',
      compression: { adopted: false, triggerTokens: 500, triggerBasis: 'local_estimate' },
      usage: { inputTokens: '450', outputTokens: '30' },
    },
  });
  const after = trajectoryEventSchema.parse({
    ...base,
    sequence: '21',
    eventId: `te_${'b'.repeat(64)}`,
    kind: 'context',
    executionId: undefined,
    parentExecutionId: undefined,
    sourceEventType: 'context.compressed',
    attributes: {
      compressionId: 'cmp',
      compressionTrigger: 'automatic',
      action: 'published',
      compression: {
        adopted: true,
        accounting: { basis: 'local-context-estimate-v1', beforeTokens: 500, afterTokens: 100 },
      },
    },
  });
  const h = harness([...f.events, before, after]);
  await h.render();
  await select('execution:compression-model');
  await h.setState({ ...h.state(), selectedObservationId: before.eventId });
  expect(detail().textContent).toContain('未确认采用');
  expect(detail().textContent).toContain('未采用，不能计算实际压后容量');
  expect(detail().textContent).toContain('输入 450');
  await select(`event:${after.eventId}`);
  expect(detail().textContent).toContain('压缩已采用');
  expect(detail().textContent).toContain('400 Token');
  expect(detail().textContent).toContain('80.0%');
  expect(h.opened).toHaveLength(0);
  const compressionMarker = document.querySelector<HTMLButtonElement>(
    '.trajectory-request-marker[data-request-owner="execution:compression-model"]',
  );
  expect(compressionMarker).not.toBeNull();
  await act(() => compressionMarker!.click());
  expect(h.state().selectedRequestId).toBe('execution:compression-model');
  expect(h.state().selectedNodeId).toBe('execution:compression-model');
  const requestDetail = document.querySelector<HTMLElement>('[aria-label="模型请求详情"]')!;
  expect([...requestDetail.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(
    ['概述', '选项', '用量', '计时'],
  );
  const calls = [...requestDetail.querySelectorAll('dt')].find(
    (item) => item.textContent === '发起工具请求',
  )?.nextElementSibling?.textContent;
  expect(calls).toContain('未保存');
  expect(calls).not.toBe('0');
  expect(h.opened).toHaveLength(0);
  await tab('用量');
  expect(requestDetail.textContent).toContain('450');
  expect(requestDetail.textContent).toContain('30');
  expect(h.opened).toHaveLength(0);
});

test('10000-level legal source hierarchy remains intact while ordinary reading rows are flat and iterative', () => {
  const events = Array.from({ length: 10000 }, (_, index) =>
    trajectoryEventSchema.parse({
      schema: 'kite.trajectory',
      schemaVersion: 1,
      eventId: `te_${(index + 1).toString(16).padStart(64, '0')}`,
      sequence: String(index + 1),
      origin: { storeId: 'store', cursor: String(index + 1) },
      sessionId: 'session',
      workspaceId: 'workspace',
      executionId: `deep-${index}`,
      ...(index > 0 ? { parentExecutionId: `deep-${index - 1}` } : {}),
      kind: 'tool',
      phase: 'completed',
      sourceEventType: 'tool.completed',
      sourceRecordRevision: '1',
      occurredAt: null,
      identityConfidence: 'verified_origin',
      recordedStatus: 'succeeded',
      evidenceRefs: [],
      attributes: { definitionId: 'deep' },
    }),
  );
  const state = initialTrajectoryViewState();
  state.cursor = '10000';
  const projection = projectTrajectory(events, { atCursor: '10000', completePrefix: true });
  const source = buildTrajectoryTree(projection, []);
  expect(source.byId.get('execution:deep-9999')!.parentId).toBe('execution:deep-9998');
  let originalDepth = 0,
    current = source.byId.get('execution:deep-9999');
  while (current?.parentId) {
    originalDepth++;
    current = source.byId.get(current.parentId);
  }
  expect(originalDepth).toBe(10000);
  const html = renderToStaticMarkup(
    <TrajectoryPanel
      state={state}
      onStateChange={() => {}}
      events={[]}
      projection={projection}
      integrity={integrity}
      mode="history"
      playing={false}
      exhausted
      onSeek={() => {}}
      onStep={() => {}}
      onPlay={() => {}}
      onPause={() => {}}
      onReturnToLatest={() => {}}
    />,
  );
  expect(html.match(/data-trajectory-node="execution:deep-/g)).toHaveLength(10000);
  expect(
    /data-trajectory-node="execution:deep-9999" data-trajectory-row="execution:deep-9999" data-trajectory-parent="session" data-depth="1"/.test(
      html,
    ),
  ).toBe(true);
  expect(html).not.toContain('生命周期');
  expect(html).not.toContain('决策步骤');
});

test('public message updates aggregate one row, retain exact revisions and do not infer missing conversation records', async () => {
  const f = facts();
  const make = (
    sequence: number,
    id: string,
    role: 'user' | 'assistant',
    status: 'complete' | 'incomplete',
    revision: number,
    executionId?: string,
  ) =>
    trajectoryEventSchema.parse({
      ...f.tool,
      eventId: `te_${sequence.toString(16).padStart(64, '0')}`,
      sequence: String(sequence),
      sourceRecordRevision: String(revision),
      sourceEventType: 'message.updated',
      kind: 'message',
      phase: 'observed',
      executionId,
      parentExecutionId: undefined,
      attributes: {
        messageId: id,
        role,
        status,
        messageSeq: String(sequence),
        revision: String(revision),
      },
      evidenceRefs: [material(`${id}-${revision}`, 'message')],
    });
  const user = make(20, 'human', 'user', 'complete', 1),
    prefix = make(21, 'reply', 'assistant', 'incomplete', 1, 'retry'),
    final = make(22, 'reply', 'assistant', 'complete', 2, 'retry'),
    next = make(23, 'next', 'user', 'complete', 1);
  const pending = {
    ...make(24, 'in-progress', 'assistant', 'incomplete', 1, 'retry'),
    phase: 'running' as const,
  };
  const h = harness([...f.events, user, prefix, final, next, pending], pending.sequence);
  h.failedMaterials.add('next-1');
  h.values.set('reply-1', { role: 'assistant', status: 'incomplete', content: 'original prefix' });
  h.values.set('reply-2', {
    role: 'assistant',
    status: 'complete',
    content: '**final public reply**',
  });
  await h.render();
  expect(document.querySelectorAll('[data-trajectory-node="message:reply"]')).toHaveLength(1);
  expect(node('message:reply').querySelector('.trajectory-node-status')).toBeNull();
  expect(node('message:human').querySelector('.trajectory-node-status')).toBeNull();
  expect(
    node('message:in-progress').querySelector('.trajectory-node-status')?.getAttribute('title'),
  ).toBe('运行中');
  expect(node('message:reply').dataset.trajectoryParent).toBe('run:run');
  await select('message:reply');
  expect(tabLabels()).toEqual(['内容']);
  expect(h.opened).toHaveLength(1);
  expect(detail().textContent).toContain('final public reply');
  expect(detail().textContent).not.toContain('重试读取材料');
  const messageTrigger = () => detail().querySelector('[data-slot="accordion-trigger"]')!;
  expect(detail().querySelectorAll('[data-slot="accordion-trigger"]')).toHaveLength(1);
  expect(messageTrigger().textContent).toBe('消息正文');
  expect(messageTrigger().getAttribute('aria-expanded')).toBe('true');
  expect(detail().textContent).not.toContain('来源 #');
  expect(detail().querySelector('.trajectory-material-source')).toBeNull();
  await click('消息正文');
  expect(messageTrigger().getAttribute('aria-expanded')).toBe('false');
  expect(detail().textContent).not.toContain('final public reply');
  expect(h.opened).toHaveLength(1);
  await click('消息正文');
  expect(detail().textContent).toContain('final public reply');
  expect(h.opened).toHaveLength(1);
  await h.setState({ ...h.state(), selectedObservationId: prefix.eventId });
  expect(messageTrigger().getAttribute('aria-expanded')).toBe('true');
  expect(detail().textContent).not.toContain('来源 #');
  expect(detail().textContent).toContain('original prefix');
  expect(detail().textContent).toContain('尚未完整结束');
  expect(detail().textContent).not.toContain('final public reply');
  await all();
  expect(document.querySelectorAll('[data-trajectory-node="message:reply"]')).toHaveLength(1);
  expect(h.state().selectedObservationId).toBe(prefix.eventId);
  await h.setState({ ...h.state(), workbenchTab: 'raw' });
  expect(tabLabels()).toEqual(['内容']);
  expect(detail().textContent).toContain('original prefix');
  expect(detail().textContent).not.toContain('final public reply');
  expect(h.opened.at(-1)!.map((value) => [value.eventId, value.contentVersion])).toEqual([
    [prefix.eventId, 'reply-1-version'],
  ]);
  await h.render(false, true);
  expect(detail().textContent).not.toContain('FUTURE MATERIAL');
  expect(detail().textContent).not.toContain('final public reply');
  expect(h.state().selectedObservationId).toBe(prefix.eventId);
  await h.render();
  expect(detail().textContent).toContain('original prefix');
  expect(tabLabels()).toEqual(['内容']);
  expect(document.querySelector('[aria-label="材料版本"]')).toBeNull();
  await h.remount();
  expect(h.state().selectedObservationId).toBe(prefix.eventId);
  expect(detail().textContent).toContain('original prefix');
  await select('message:next');
  const unavailable = detail().querySelector('.trajectory-material-status')!;
  const status = unavailable.querySelector('[role="status"]')!;
  const retry = unavailable.querySelector('button')!;
  expect(status.textContent).toBe('此材料当前不可读取。');
  expect(retry.getAttribute('aria-describedby')).toBe(status.id);
  await click('重试读取材料');
  expect(h.retries()).toBe(1);
});

test('canonical message content preserves complete attachment descriptions, duplicates and zero without an empty body accordion', async () => {
  const f = facts();
  const names = ['attachment-only', 'blank-human', 'json-human', 'normal-human'];
  const messages = names.map((id, index) =>
    trajectoryEventSchema.parse({
      ...f.tool,
      sequence: String(20 + index),
      eventId: `te_${(20 + index).toString(16).padStart(64, '0')}`,
      kind: 'message',
      phase: 'observed',
      executionId: undefined,
      parentExecutionId: undefined,
      attributes: {
        messageId: id,
        role: 'user',
        messageSeq: String(index + 1),
        revision: '1',
        status: 'complete',
      },
      evidenceRefs: [material(id, 'message')],
    }),
  );
  const h = harness([...f.events, ...messages]);
  const attachment = { name: 'empty.txt', mediaType: 'text/plain', size: 0 };
  const literal = '{"session_files":[{"path":"/user-pasted/original.json"}]}';
  h.values.set('attachment-only', {
    role: 'user',
    status: 'complete',
    content: '',
    attachments: [attachment, { ...attachment }],
  });
  h.values.set('blank-human', { role: 'user', status: 'complete', content: ' \n ' });
  h.values.set('json-human', { role: 'user', status: 'complete', content: literal });
  h.values.set('normal-human', {
    role: 'user',
    status: 'complete',
    content: '正常用户正文，保留原内容。',
  });
  const original = JSON.stringify(messages);
  await h.render();
  await select('message:attachment-only');
  expect(tabLabels()).toEqual(['内容']);
  expect(detail().querySelector('[data-slot="accordion-trigger"]')).toBeNull();
  expect(detail().textContent).not.toContain('消息正文为空');
  const attachments = detail().querySelector('[aria-label="已保存附件"]')!;
  expect(attachments).not.toBeNull();
  expect(attachments.querySelectorAll('.trajectory-attachment-description')).toHaveLength(2);
  expect(
    [...attachments.querySelectorAll('.trajectory-attachment-name')].map(
      (item) => item.textContent,
    ),
  ).toEqual(['empty.txt', 'empty.txt']);
  expect(
    [...attachments.querySelectorAll('.trajectory-attachment-metadata')].map(
      (item) => item.textContent,
    ),
  ).toEqual(['text/plain · 0 字节', 'text/plain · 0 字节']);
  expect(attachments.querySelector('a, img')).toBeNull();
  expect(h.opened.at(-1)!.map((view) => [view.eventId, view.contentVersion])).toEqual([
    [messages[0]!.eventId, 'attachment-only-version'],
  ]);
  await select('message:blank-human');
  expect(detail().textContent).toContain('正文仅包含空白字符（已保存）');
  expect(detail().querySelector('[data-slot="accordion-trigger"]')).toBeNull();
  await select('message:json-human');
  expect(detail().textContent).toContain(literal);
  await select('message:normal-human');
  expect(detail().textContent).toContain('正常用户正文，保留原内容。');
  expect(JSON.stringify(messages)).toBe(original);
});

test('legacy virtual input renders only its exact saved image descriptors and retains literal user context across attempts', async () => {
  const f = facts();
  const planned = f.events.find(
    (event) => event.executionId === 'retry' && event.phase === 'planned',
  )!;
  planned.evidenceRefs.push(material('image-retry-input', 'model_input'));
  const h = harness(f.events);
  const images = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].map((mediaType) => ({
    mediaType,
    data: 'AAAA',
  }));
  const literal = '{"session_files":[{"path":"/user-pasted/keep-this.json"}]}';
  h.values.set('image-retry-input', {
    request: {
      modelId: 'opaque-original',
      messages: [
        { role: 'user', content: '用户图片原文。', images },
        { role: 'user', content: literal },
        { role: 'user', content: '后续正常用户上下文。' },
      ],
      tools: [],
    },
  });
  h.values.set('input', {
    request: {
      modelId: 'opaque-original',
      messages: [{ role: 'user', content: '首次图片请求原文。', images: [images[0]] }],
      tools: [],
    },
  });
  const original = JSON.stringify(f.events);
  await h.render();
  await select('execution:model:part:input');
  expect(detail().textContent).toContain('用户图片原文');
  expect(
    [...detail().querySelectorAll<HTMLImageElement>('[aria-label="已保存请求图片"] img')].map(
      (image) => image.getAttribute('src'),
    ),
  ).toEqual(images.map((image) => `data:${image.mediaType};base64,${image.data}`));
  expect(h.opened.at(-1)!.map((view) => view.evidenceId)).toEqual(['image-retry-input']);
  const reads = h.opened.length;
  await click('用户上下文 · 2');
  expect(detail().textContent).toContain(literal);
  await click('用户上下文 · 3');
  expect(detail().textContent).toContain('后续正常用户上下文');
  expect(h.opened).toHaveLength(reads);
  await h.setState({ ...h.state(), selectedObservationId: f.input.eventId });
  expect(detail().textContent).toContain('首次图片请求原文');
  expect(detail().textContent).not.toContain('后续正常用户上下文');
  expect(detail().textContent).not.toContain(literal);
  expect([...detail().querySelectorAll('img')].map((image) => image.getAttribute('src'))).toEqual([
    'data:image/png;base64,AAAA',
  ]);
  expect(h.opened.at(-1)!.map((view) => [view.eventId, view.evidenceId])).toEqual([
    [f.input.eventId, 'input'],
  ]);
  await h.render(false, true);
  expect(detail().querySelector('img')).toBeNull();
  expect(detail().textContent).not.toContain('FUTURE MATERIAL');
  await h.render();
  expect(detail().querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA');
  expect(h.state().selectedObservationId).toBe(f.input.eventId);
  expect(JSON.stringify(f.events)).toBe(original);
});

test('a proven delegated task preview keeps its readable original prompt and complete launch JSON on the same reference', async () => {
  const base = facts().tool;
  const make = (n: number, values: Record<string, unknown>) =>
    trajectoryEventSchema.parse({
      ...base,
      sequence: String(n),
      eventId: `te_${n.toString(16).padStart(64, '0')}`,
      executionOriginStoreId: 'store',
      runOriginStoreId: 'store',
      parentExecutionId: undefined,
      ...values,
    });
  const display = {
    kind: 'task',
    operation: 'spawn',
    targetExecutionId: 'delegate-job',
    targetExecutionOriginStoreId: 'store',
    targetSessionId: 'child',
    targetRunId: 'child-run',
  };
  const launch = make(2, {
    kind: 'tool',
    executionId: 'delegate-launch',
    phase: 'planned',
    recordedStatus: 'planned',
    attributes: { definitionId: 'task.spawn', display },
    evidenceRefs: [material('delegated-input', 'tool_input')],
  });
  const events = [
    make(1, {
      kind: 'run',
      executionId: undefined,
      phase: 'running',
      attributes: {},
      evidenceRefs: [],
    }),
    launch,
    make(3, {
      kind: 'tool',
      executionId: 'delegate-launch',
      attributes: { definitionId: 'task.spawn', display: { ...display, accepted: true } },
      evidenceRefs: [],
    }),
    make(4, {
      kind: 'job',
      executionId: 'delegate-job',
      parentExecutionId: 'delegate-launch',
      parentExecutionOriginStoreId: 'store',
      phase: 'running',
      recordedStatus: 'running',
      attributes: {
        definitionId: 'task.agent',
        childSessionId: 'child',
        display: { kind: 'task', targetSessionId: 'child', targetRunId: 'child-run' },
      },
      evidenceRefs: [],
    }),
  ];
  const input = {
    prompt: '检查登录守卫，返回准确审查结论。',
    taskName: '登录守卫审查',
    preset: 'read-only-reviewer',
  };
  const h = harness(events);
  h.values.set('delegated-input', input);
  await h.render();
  await select('execution:delegate-launch');
  expect(tabLabels()).toEqual(['概述', '预览']);
  await tab('预览');
  const delegation = detail().querySelector('.trajectory-content-accordion')!;
  expect(delegation.textContent).toContain('委派任务');
  expect(delegation.textContent).toContain('任务名称登录守卫审查');
  expect(delegation.textContent).toContain('预设角色read-only-reviewer');
  expect(delegation.textContent).toContain(input.prompt);
  const json = detail().querySelector('[aria-label="原公开 JSON"]')!;
  expect(JSON.parse(json.textContent!)).toEqual(input);
  expect(
    h.opened.at(-1)!.map((view) => [view.eventId, view.evidenceId, view.contentVersion]),
  ).toEqual([[launch.eventId, 'delegated-input', 'delegated-input-version']]);
  const reads = h.opened.length;
  await click('委派任务');
  expect(delegation.textContent).not.toContain(input.prompt);
  expect(JSON.parse(json.textContent!)).toEqual(input);
  expect(h.opened).toHaveLength(reads);
});

test('compression context preview retains exact message sequence zero and original range boundaries', async () => {
  const base = facts().tool;
  const context = trajectoryEventSchema.parse({
    ...base,
    sequence: '20',
    eventId: `te_${'b'.repeat(64)}`,
    kind: 'context',
    executionId: undefined,
    parentExecutionId: undefined,
    sourceEventType: 'context.compressed',
    attributes: {
      compressionId: 'context-range',
      compressionTrigger: 'automatic',
      action: 'compressed',
      compression: {
        adopted: true,
        accounting: { basis: 'local-context-estimate-v1', beforeTokens: 0, afterTokens: 0 },
      },
    },
    evidenceRefs: [material('exact-context-range', 'context')],
  });
  const h = harness([context]);
  h.values.set('exact-context-range', {
    selection: {
      boundarySeq: '0',
      tailFromSeq: '0',
      ranges: [
        { afterSeq: '0', throughSeq: '0' },
        { afterSeq: '1', throughSeq: '3' },
      ],
    },
  });
  await h.render();
  await select(`event:${context.eventId}`);
  await tab('预览');
  expect(detail().textContent).toContain('压缩后保留的消息范围');
  expect(detail().textContent).toContain('压缩边界消息消息序号 0');
  expect(detail().textContent).toContain('保留尾部消息从消息序号 0 开始');
  expect(detail().textContent).toContain('消息序号大于 0，至 0（含）');
  expect(detail().textContent).toContain('消息序号大于 1，至 3（含）');
  expect(
    h.opened.at(-1)!.map((view) => [view.eventId, view.evidenceId, view.contentVersion]),
  ).toEqual([[context.eventId, 'exact-context-range', 'exact-context-range-version']]);
  const reads = h.opened.length;
  await click('压缩后保留的消息范围');
  expect(detail().textContent).not.toContain('消息序号大于 1');
  expect(h.opened).toHaveLength(reads);
});

test('full event rows sharing one administrative owner keep independent observations and original recorded states', async () => {
  const f = facts();
  const first = trajectoryEventSchema.parse({
    ...f.tool,
    sequence: '20',
    eventId: `te_${'c'.repeat(64)}`,
    kind: 'command',
    executionId: undefined,
    parentExecutionId: undefined,
    phase: 'planned',
    sourceEventType: 'command.planned',
    attributes: { commandId: 'admin-command', commandType: 'submit' },
    evidenceRefs: [],
  });
  const second = trajectoryEventSchema.parse({
    ...first,
    sequence: '21',
    eventId: `te_${'d'.repeat(64)}`,
    phase: 'completed',
    sourceEventType: 'command.completed',
  });
  const h = harness([...f.events, first, second]);
  await h.render();
  await all();
  const selectEvent = async (id: string) => {
    const row = document.querySelector<HTMLElement>(`[data-trajectory-row="event:${id}"]`)!;
    expect(row).not.toBeNull();
    await act(() => row.querySelector<HTMLButtonElement>('.trajectory-node-select')!.click());
  };
  await selectEvent(first.eventId);
  expect(tabLabels()).toEqual(['概述']);
  expect(detail().textContent).toContain('已计划');
  expect(detail().textContent).not.toContain('已完成');
  expect(h.state().selectedObservationId).toBe(first.eventId);
  expect(h.state().selectedNodeId).toBe(`event:${first.eventId}`);
  await selectEvent(second.eventId);
  expect(h.state().selectedObservationId).toBe(second.eventId);
  expect(detail().textContent).toContain('已完成');
  expect(detail().textContent).not.toContain('已计划');
  expect(document.querySelectorAll('[aria-pressed="true"].trajectory-node-select')).toHaveLength(1);
  expect(h.opened).toHaveLength(0);
});

test('legacy and future unknown records stay distinct, expose original safe metadata and never invent tool tabs', async () => {
  const f = facts();
  const legacy = trajectoryEventSchema.parse({
    ...f.unknown,
    sequence: '20',
    eventId: `te_${'e'.repeat(64)}`,
    identityConfidence: 'legacy_local',
    sourceEventType: 'execution.planned',
    attributes: { reason: 'legacy_fields_missing' },
  });
  const future = trajectoryEventSchema.parse({
    ...f.unknown,
    sequence: '21',
    eventId: `te_${'f'.repeat(64)}`,
    sourceEventType: 'future.tool_event',
    attributes: { reason: 'unrecognized_source_type' },
  });
  const h = harness([...f.events, legacy, future]);
  await h.render();
  await all();
  await select(`event:${legacy.eventId}`);
  assertCleanDetailChrome();
  expect(node(`event:${legacy.eventId}`).textContent).toContain('旧记录 · execution.planned');
  expect(tabLabels()).toEqual(['概述']);
  expect(node(`event:${legacy.eventId}`).textContent).toContain('旧记录');
  expect(h.state().selectedObservationId).toBe(legacy.eventId);
  await select(`event:${future.eventId}`);
  assertCleanDetailChrome();
  expect(node(`event:${future.eventId}`).textContent).toContain('未识别事件 · future.tool_event');
  expect(tabLabels()).toEqual(['概述']);
  expect(h.state().selectedObservationId).toBe(future.eventId);
  expect(detail().textContent).not.toContain('旧记录');
  expect(h.opened).toHaveLength(0);
});

test('virtualized long lists keep the focused offscreen row mounted during manual scrolling', async () => {
  const f = facts();
  const events = Array.from({ length: 500 }, (_, index) =>
    trajectoryEventSchema.parse({
      ...f.tool,
      eventId: `te_${(index + 1).toString(16).padStart(64, '0')}`,
      sequence: String(index + 1),
      executionId: `parallel-${index}`,
      parentExecutionId: undefined,
      runId: undefined,
      attributes: { definitionId: 'parallel' },
      evidenceRefs: [],
    }),
  );
  const h = harness(events);
  await h.render();
  const viewport = document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!;
  Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 190 });
  await act(() => TestResizeObserver.notify());
  const first =
    node('execution:parallel-0').querySelector<HTMLButtonElement>('.trajectory-node-select')!;
  await act(() => first.focus());
  await act(() => {
    viewport.scrollTop = 12000;
    viewport.dispatchEvent(new dom.window.Event('scroll', { bubbles: true }));
  });
  expect(first.isConnected).toBe(true);
  expect(document.activeElement).toBe(first);
  expect(document.querySelectorAll('[data-trajectory-node]').length).toBeLessThan(40);
  expect(node('execution:parallel-320')).toBeDefined();
  expect(h.opened).toHaveLength(0);
});

test('typed plan steps and MCP structured results survive the read-only renderer without duplicate raw fallback', async () => {
  const { TrajectoryResult, TrajectoryFileChange } = await import(
    '../../src/desktop/trajectory/TrajectoryResult'
  );
  const plan = renderToStaticMarkup(
    <TrajectoryResult
      data={{
        outcome: 'succeeded',
        content: 'duplicate fallback',
        presentation: {
          kind: 'plan',
          operation: 'read',
          text: 'Original plan',
          steps: [{ id: 'step-1', title: 'Original first step', status: 'completed' }],
        },
      }}
    />,
  );
  expect(plan).toContain('Original first step');
  expect(plan).toContain('已完成');
  expect(plan).not.toContain('duplicate fallback');
  const mcp = renderToStaticMarkup(
    <TrajectoryResult
      data={{
        outcome: 'succeeded',
        content: 'duplicate fallback',
        presentation: {
          kind: 'mcp',
          isError: false,
          text: ['Original MCP result'],
          structuredContent: { result: 7 },
        },
      }}
    />,
  );
  expect(mcp).toContain('Original MCP result');
  expect(mcp).toContain('&quot;result&quot;');
  expect(mcp).not.toContain('duplicate fallback');
  const diff = renderToStaticMarkup(
    <TrajectoryFileChange
      data={{ format: 'line_diff', path: 'original.ts', text: '-before\n+after', truncated: true }}
    />,
  );
  expect(diff).toContain('trajectory-diff-added');
  expect(diff).toContain('trajectory-diff-removed');
  expect(diff).toContain('原差异已截断');
  expect(diff).not.toContain('<button');
});

test('automatic approval details show the check request and outcome without empty Agent phases or internal IDs', async () => {
  const base = facts().tool;
  const make = (sequence: number, values: Record<string, unknown>): TrajectoryEvent =>
    trajectoryEventSchema.parse({
      ...base,
      eventId: `te_${sequence.toString(16).padStart(64, '0')}`,
      sequence: String(sequence),
      sourceRecordRevision: String(sequence),
      ...values,
    });
  const events = [
    make(1, { executionId: 'guarded-tool', parentExecutionId: undefined, evidenceRefs: [] }),
    make(2, {
      kind: 'command',
      executionId: undefined,
      parentExecutionId: undefined,
      runId: undefined,
      attributes: { commandId: 'check-command', commandType: 'authorization.check' },
      evidenceRefs: [],
    }),
    make(3, {
      kind: 'model',
      executionId: 'approval-check',
      parentExecutionId: 'guarded-tool',
      parentExecutionOriginStoreId: 'store',
      runId: undefined,
      phase: 'completed',
      attributes: { commandId: 'check-command', definitionId: 'OPAQUE_CHECKER_ID' },
      evidenceRefs: [
        material('check-input', 'model_input'),
        material('check-output', 'model_output'),
      ],
    }),
  ];
  const h = harness(events, '3');
  h.values.set('check-input', {
    request: {
      messages: [
        { role: 'system', content: 'Exact review rule' },
        {
          role: 'user',
          content: 'Inspect the requested file write.',
          sourceIds: ['INTERNAL_CHECK_SOURCE'],
        },
      ],
      tools: [],
    },
  });
  h.values.set('check-output', {
    content: '拒绝：原请求超出用户授权范围。',
    reasoning: '',
    toolCalls: [],
    complete: true,
  });
  await h.render();
  expect(node('execution:approval-check').textContent).toContain('审批');
  expect(node('execution:approval-check').textContent).toContain('自动审批检查');
  await select('execution:approval-check');
  await click('查看检查请求与结果');
  const detail = document.querySelector('[aria-label="选中节点详情"]')!;
  assertCleanDetailChrome(detail as HTMLElement);
  expect(detail.textContent).toContain('检查请求');
  expect(detail.textContent).toContain('检查结果');
  expect(detail.textContent).toContain('Inspect the requested file write.');
  expect(detail.textContent).toContain('拒绝：原请求超出用户授权范围。');
  expect(detail.textContent).not.toContain('未保存可展示的思考');
  expect(detail.textContent).not.toContain('可用工具 · 0');
  expect(detail.textContent).not.toContain('INTERNAL_CHECK_SOURCE');
  expect(detail.textContent).not.toContain('OPAQUE_CHECKER_ID');
  expect(detail.querySelector('[aria-label="审批检查请求"] details')?.hasAttribute('open')).toBe(
    false,
  );
  expect(h.opened.at(-1)?.map((view) => view.evidenceId)).toEqual(['check-input', 'check-output']);
});

test('an approval flow shows the original automatic check and waiting human confirmation together', async () => {
  const base = facts().tool;
  const make = (sequence: number, values: Record<string, unknown>): TrajectoryEvent =>
    trajectoryEventSchema.parse({
      ...base,
      eventId: `te_${sequence.toString(16).padStart(64, '0')}`,
      sequence: String(sequence),
      origin: { storeId: 'store', cursor: String(sequence) },
      sourceRecordRevision: String(sequence),
      executionOriginStoreId: 'store',
      runOriginStoreId: 'store',
      parentExecutionId: undefined,
      evidenceRefs: [],
      ...values,
    });
  const h = harness(
    [
      make(1, { executionId: 'guarded-tool' }),
      make(2, {
        kind: 'model',
        executionId: 'approval-check',
        parentExecutionId: 'guarded-tool',
        parentExecutionOriginStoreId: 'store',
        runId: undefined,
        runOriginStoreId: undefined,
        phase: 'completed',
        recordedStatus: 'succeeded',
        attributes: { commandId: 'check-command', display: { kind: 'model', operation: 'review' } },
        evidenceRefs: [
          material('flow-input', 'model_input'),
          material('flow-result', 'model_output'),
        ],
      }),
      make(3, {
        kind: 'interaction',
        executionId: 'guarded-tool',
        phase: 'waiting_interaction',
        recordedStatus: 'pending',
        sourceEventType: 'interaction.requested',
        attributes: {
          interactionId: 'confirmation',
          interactionKind: 'approval',
          revision: '1',
          decision: 'requested',
        },
        evidenceRefs: [material('flow-confirmation', 'interaction')],
      }),
    ],
    '3',
  );
  h.values.set('flow-input', {
    request: { messages: [{ role: 'user', content: 'Check the process.' }] },
  });
  h.values.set('flow-result', { content: '风险检查完成。', complete: true });
  h.values.set('flow-confirmation', {
    request: { title: '启动原生进程', options: [{ id: 'approve_once', label: '仅允许本次' }] },
  });

  await h.render();
  const row = node('execution:approval-check');
  expect(row.textContent).toContain('审批流程');
  expect(row.textContent).toContain('待人工确认');
  expect(document.querySelector('[data-trajectory-row="interaction:confirmation"]')).toBeNull();
  await select('execution:approval-check');
  await click('查看审批过程');
  const detail = document.querySelector('[aria-label="选中节点详情"]')!;
  expect(detail.textContent).toContain('检查请求');
  expect(detail.textContent).toContain('检查结果');
  expect(detail.textContent).toContain('人工确认');
  expect(detail.textContent).toContain('风险检查完成。');
  expect(detail.textContent).toContain('启动原生进程');
  expect(h.opened.at(-1)?.map((view) => view.evidenceId)).toEqual([
    'flow-input',
    'flow-result',
    'flow-confirmation',
  ]);
});

test('Shell results omit empty stream groups while preserving errors, gaps and independent repeated output', async () => {
  const { TrajectoryResult } = await import('../../src/desktop/trajectory/TrajectoryResult');
  const data = {
    outcome: 'failed',
    content: 'Additional failure context',
    presentation: {
      kind: 'shell',
      operation: 'execute',
      status: 'failed',
      exitCode: 1,
      stdout: '',
      stderr: 'Original diagnostic',
      truncated: true,
      output: [
        { sequence: '1', throughSequence: '1', stream: 'stdout', content: '' },
        { sequence: '2', throughSequence: '2', stream: 'stdout', content: ' ' },
        { sequence: '3', throughSequence: '3', stream: 'gap', content: '', droppedBytes: '9' },
        { sequence: '4', throughSequence: '4', stream: 'stdout', content: 'Repeated output' },
        { sequence: '5', throughSequence: '5', stream: 'stdout', content: 'Repeated output' },
      ],
    },
  };
  const original = structuredClone(data);
  const page = new JSDOM(renderToStaticMarkup(<TrajectoryResult data={data} />));
  const body = page.window.document.body;
  const headings = [...body.querySelectorAll('h4')].map((element) => element.textContent);
  expect(headings).toEqual([
    'stderr',
    'stdout · #2–2',
    'gap · #3–3',
    'stdout · #4–4',
    'stdout · #5–5',
  ]);
  expect(body.textContent).toContain('Original diagnostic');
  expect(body.textContent).toContain('丢弃 9 字节');
  expect(body.textContent).toContain('原输出已截断');
  expect(body.textContent).toContain('失败');
  expect(body.textContent).toContain('退出码');
  expect(body.textContent?.split('Repeated output')).toHaveLength(3);
  expect([...body.querySelectorAll('pre')].some((element) => element.textContent === ' ')).toBe(
    true,
  );
  expect(body.textContent).toContain('Additional failure context');
  expect(
    [...body.querySelectorAll('details')].some((element) =>
      element.textContent?.includes('Additional failure context'),
    ),
  ).toBe(false);
  expect(data).toEqual(original);
  page.window.close();
});

test('prototype presentation exposes semantic lanes, exact time geometry and lightweight typed rows without body reads', async () => {
  const f = facts();
  f.events = f.events.map((event) =>
    ['model', 'tool'].includes(event.kind)
      ? { ...event, occurredAt: Number(event.sequence) * 1000 }
      : event,
  );
  const user = trajectoryEventSchema.parse({
    ...f.tool,
    sequence: '20',
    eventId: `te_${'e'.repeat(64)}`,
    occurredAt: 20000,
    kind: 'message',
    phase: 'observed',
    executionId: undefined,
    parentExecutionId: undefined,
    attributes: {
      messageId: 'visual-user',
      role: 'user',
      messageSeq: '1',
      revision: '1',
      status: 'complete',
    },
    evidenceRefs: [],
  });
  const h = harness([...f.events, user], undefined, [], 'history', {
    integrity: { ...integrity, facts: 'partial' },
    errorCode: 'fixture_trajectory_read_failed',
  });
  await h.render();
  const labels = [...document.querySelectorAll('.trajectory-timeline-lane-label')].map(
    (element) => element.textContent,
  );
  for (const label of ['输入 / 回复', '思考', '工具 / 子任务', '压缩 / 审批'])
    expect(labels).toContain(label);
  expect(document.querySelector('.trajectory-timeline-ruler')).not.toBeNull();
  expect(document.querySelector('.trajectory-timeline-gridline')).not.toBeNull();
  expect(
    document.querySelector(
      '[data-trajectory-marker="message:visual-user"].trajectory-time-instant',
    ),
  ).not.toBeNull();
  expect(document.querySelector('.trajectory-time-duration')).not.toBeNull();
  expect(document.querySelector('.trajectory-timeline-domain[data-unknown="true"]')).not.toBeNull();
  expect(node(thinkingId).querySelector('.trajectory-type-badge')!.textContent).toBe('思考');
  expect(node('execution:tool').querySelector('.trajectory-type-badge')!.textContent).toBe('工具');
  expect(
    node('message:visual-user').querySelector('.trajectory-type-badge')!.getAttribute('data-tone'),
  ).toBe('user');
  expect(node('execution:tool').querySelector('.trajectory-row-branch')).not.toBeNull();
  expect(node('run:run').closest('tr')!.classList.contains('trajectory-run-band')).toBe(true);
  expect(node('run:run').querySelector('.trajectory-run-count')).toBeNull();
  expect(document.querySelector('.trajectory-timeline-explanation')).toBeNull();
  expect(document.body.textContent).not.toContain('事实覆盖尚未完整核实');
  expect(document.body.textContent).toContain('轨迹读取未完成');
  expect(document.body.textContent).not.toContain('fixture_trajectory_read_failed');
  expect(document.querySelector<HTMLButtonElement>('[aria-label="时长"]')!.textContent).toBe(
    '时长',
  );
  for (const label of ['轮次', '调用', '子调用'])
    expect(document.querySelector(`button[aria-label="${label}"]`)).toBeNull();
  await click('时长');
  expect(document.querySelector('.trajectory-timeline-explanation')).toBeNull();
  expect(document.querySelector('.trajectory-time-duration')).toBeNull();
  expect(h.opened).toHaveLength(0);
  await openMenu('更多轨迹操作');
  await checkbox('轨迹信息');
  expect(document.body.textContent).toContain('事实覆盖尚未完整核实');
  expect(document.body.textContent).toContain('本次范围截至');
  expect(document.body.textContent).toContain('轨迹读取未完成');
});

test('the time ruler uses one origin and shares its break with both selectable intervals', async () => {
  const base = facts().tool;
  const event = (sequence: number, executionId: string, runId: string, occurredAt: number) =>
    trajectoryEventSchema.parse({
      ...base,
      eventId: `te_${sequence.toString(16).padStart(64, '0')}`,
      sequence: String(sequence),
      origin: { storeId: 'store', cursor: String(sequence) },
      runId,
      executionId,
      parentExecutionId: undefined,
      occurredAt,
      phase: sequence % 2 ? 'planned' : 'completed',
      recordedStatus: sequence % 2 ? 'planned' : 'succeeded',
      evidenceRefs: [],
    });
  const late = 109_708_352;
  const h = harness([
    event(1, 'early', 'first', 0),
    event(2, 'early', 'first', 95_000),
    event(3, 'late', 'second', late),
    event(4, 'late', 'second', late + 5_000),
  ]);
  await h.render();
  const rulers = document.querySelectorAll('.trajectory-timeline-ruler');
  expect(rulers).toHaveLength(1);
  const domain = rulers[0]!.closest('.trajectory-timeline-domain')!;
  expect(domain.getAttribute('aria-label')).toContain('相对时间');
  expect(domain.querySelector('.trajectory-timeline-domain-label')).toBeNull();
  expect(document.querySelector('.trajectory-timeline-footnote')).toBeNull();
  const labels = Array.from(rulers[0]!.querySelectorAll('.trajectory-timeline-tick')).map(
    (tick) => tick.textContent,
  );
  expect(labels.filter((label) => label === '0 s')).toHaveLength(1);
  expect(labels.at(-1)).toBe('30.48小时');
  const gap = rulers[0]!.querySelector<HTMLElement>('.trajectory-timeline-break')!;
  const gapLine = document.querySelector<HTMLElement>('.trajectory-timeline-break-line')!;
  expect(gap.title).toMatch(/30\s*小时.*27\s*分钟/);
  expect(gap.getAttribute('aria-label')).toBe(gap.title);
  expect(gapLine.style.left).toBe(gap.style.left);
  const early = document.querySelector<HTMLElement>('[data-trajectory-marker="execution:early"]')!;
  const recent = document.querySelector<HTMLElement>('[data-trajectory-marker="execution:late"]')!;
  const parse = Number.parseFloat;
  const gapWidth = parse(gap.style.maxInlineSize);
  const gapCenter = parse(gap.style.left);
  expect(gapWidth).toBeGreaterThan(0);
  expect(parse(early.style.left) + parse(early.style.width)).toBeCloseTo(gapCenter - gapWidth / 2);
  expect(parse(recent.style.left)).toBeCloseTo(gapCenter + gapWidth / 2);
  expect(parse(early.style.width) / parse(recent.style.width)).toBeCloseTo(19);
  await click('时长');
  expect(document.querySelector('.trajectory-timeline-break')).toBeNull();
  expect(document.querySelector('.trajectory-timeline-break-line')).toBeNull();
});

test('the overview and process fold independently and a timeline marker reveals the process', async () => {
  const h = harness(facts().events);
  const overview = () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="执行概览"]')!;
  const process = () => document.querySelector<HTMLButtonElement>('button[aria-label="执行过程"]')!;
  const content = (button: HTMLButtonElement) =>
    document.getElementById(button.getAttribute('aria-controls')!)!;
  const splitter = () => document.querySelector('[aria-label="调整执行概览和执行过程的高度"]')!;
  await h.render();
  expect(overview().getAttribute('aria-expanded')).toBe('true');
  expect(process().getAttribute('aria-expanded')).toBe('true');
  await click('执行概览');
  expect(splitter().getAttribute('aria-disabled')).toBe('true');
  expect(content(overview()).hidden).toBe(true);
  expect(content(process()).hidden).toBe(false);
  await click('执行过程');
  expect(splitter().getAttribute('aria-disabled')).toBe('true');
  expect(content(process()).hidden).toBe(true);
  expect(h.opened).toHaveLength(0);
  await h.remount();
  expect(overview().getAttribute('aria-expanded')).toBe('false');
  expect(process().getAttribute('aria-expanded')).toBe('false');

  await click('执行概览');
  expect(content(overview()).hidden).toBe(false);
  expect(content(process()).hidden).toBe(true);
  const tool = content(overview()).querySelector<HTMLButtonElement>(
    '[data-trajectory-marker="execution:tool"]',
  )!;
  await act(() => tool.click());
  expect(content(process()).hidden).toBe(false);
  expect(h.state().selectedNodeId).toBe('execution:tool');
  expect(h.state().detailOpen).toBe(true);
  await click('执行过程');
  expect(h.state().detailOpen).toBe(true);
  expect(h.state().selectedNodeId).toBe('execution:tool');
});

test('proved tool-only outputs stay hidden while thought details omit redundant navigation and preserve reading position', async () => {
  const f = outputPresenceFacts(false),
    h = harness(f.events, f.events.at(-1)!.sequence);
  await h.render();
  absent('execution:presence-model:part:reply');
  const ids = () =>
    [...document.querySelectorAll('[data-trajectory-row]')].map((row) =>
      row.getAttribute('data-trajectory-row'),
    );
  const before = ids();
  const viewport = document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!;
  await act(() => {
    viewport.scrollTop = 83;
    viewport.dispatchEvent(new dom.window.Event('scroll', { bubbles: true }));
  });
  h.values.set(f.output.evidenceId, {
    content: '',
    reasoning: `**准确保存的公开思考。**\n${'长思考内容。'.repeat(180)}`,
    toolCalls: [{ id: 'call', name: 'files.read', arguments: '{}' }],
    complete: true,
  });
  await h.render(false, true);
  expect(ids()).toEqual(before);
  expect(viewport.scrollTop).toBe(83);
  await h.render();
  await select('execution:presence-model:part:thinking');
  expect(h.state().selectedNodeId).toBe('execution:presence-model:part:thinking');
  expect(detail().querySelector('.trajectory-thought-body')?.textContent).toContain(
    '**准确保存的公开思考。**\n',
  );
  expect(detail().textContent).not.toContain('查看该次公开输出');
  expect(detail().querySelector('.trajectory-material-source')).toBeNull();
  expect(h.opened.at(-1)?.[0]?.evidenceId).toBe(f.output.evidenceId);
  expect(detail().querySelector('.trajectory-thought-preview')?.getAttribute('data-expanded')).toBe(
    'false',
  );
  await click('展开全部思考');
  expect(detail().querySelector('.trajectory-thought-preview')?.getAttribute('data-expanded')).toBe(
    'true',
  );
  await click('收起思考');
  expect(detail().querySelector('.trajectory-thought-preview')?.getAttribute('data-expanded')).toBe(
    'false',
  );
  await click('关闭节点详情');
  await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  expect((document.activeElement as HTMLElement).dataset.nodeId).toBe(
    'execution:presence-model:part:thinking',
  );
  expect(ids()).toEqual(before);
});

test('a live canonical-message handoff corrects the reading anchor by row identity, while explicit seeks keep their navigation position', async () => {
  const f = outputPresenceFacts(true),
    h = harness(f.events, f.events.at(-1)!.sequence, [], 'live');
  await h.render();
  const ids = () =>
    [...document.querySelectorAll('[data-trajectory-row]')].map(
      (row) => row.getAttribute('data-trajectory-row')!,
    );
  const initial = ids(),
    anchor = 'execution:tail-8';
  const index = initial.indexOf(anchor);
  expect(index).toBeGreaterThan(0);
  const viewport = document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!;
  await act(() => {
    viewport.scrollTop = index * 38 + 7;
    viewport.dispatchEvent(new dom.window.Event('scroll', { bubbles: true }));
  });
  const reference = material('canonical-output', 'message');
  f.events.push(
    f.make(18, {
      kind: 'message',
      executionId: 'presence-model',
      parentExecutionId: undefined,
      phase: 'observed',
      recordedStatus: 'complete',
      attributes: {
        messageId: 'canonical',
        role: 'assistant',
        messageSeq: '1',
        revision: '18',
        status: 'complete',
        display: {
          kind: 'message',
          outputPresence: {
            hasText: true,
            toolCallCount: 0,
            complete: true,
            evidenceId: reference.evidenceId,
            contentVersion: reference.contentVersion,
          },
        },
      },
      evidenceRefs: [reference],
    }),
  );
  await h.setState({
    ...h.state(),
    cursor: '18',
    descriptor: { ...h.state().descriptor!, upperCursor: '18' },
  });
  absent('execution:presence-model:part:reply');
  expect(viewport.scrollTop).toBe(ids().indexOf(anchor) * 38 + 7);
  expect(viewport.scrollTop).toBe((index - 1) * 38 + 7);
  await h.setState({
    ...h.state(),
    cursor: '17',
    descriptor: { ...h.state().descriptor!, upperCursor: '17' },
    readingAnchor: { eventId: anchor, offset: 0, scrollTop: 42 },
  });
  // The explicit replay/navigation state is respected by the normal restoration path.
  expect(document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!.scrollTop).toBe(42);
});

test('opening and closing docked details preserves focus and the list reading position', async () => {
  const original = Object.getOwnPropertyDescriptor(
    dom.window.HTMLElement.prototype,
    'clientHeight',
  );
  Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get() {
      return this.getAttribute('aria-label') === '轨迹事件树' ? 190 : 0;
    },
  });
  try {
    const h = harness(facts().events);
    await h.render();
    const first = document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!;
    await act(() => {
      first.scrollTop = 114;
      first.dispatchEvent(new dom.window.Event('scroll', { bubbles: true }));
    });
    const selected =
      node('execution:tool').querySelector<HTMLButtonElement>('.trajectory-node-select')!;
    await act(() => {
      selected.focus();
      selected.click();
    });
    const opened = document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!;
    expect(opened).toBe(first);
    expect(document.activeElement).toBe(selected);
    expect(opened.scrollTop).toBe(114);
    expect(h.state().readingAnchor.scrollTop).toBe(114);
    const close = detail().querySelector<HTMLButtonElement>('[aria-label="关闭节点详情"]')!;
    await act(() => {
      close.focus();
      close.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    const closed = document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!;
    expect(closed.scrollTop).toBe(114);
    expect(h.state().readingAnchor.scrollTop).toBe(114);
    expect(h.state().detailOpen).toBe(false);
    expect(selected.getAttribute('aria-pressed')).toBe('false');
    expect(selected.closest('tr')?.getAttribute('aria-selected')).toBe('false');
    expect(node('execution:tool').classList.contains('trajectory-node-selected')).toBe(false);
    expect(document.activeElement).toBe(selected);
  } finally {
    if (original) Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', original);
    else Reflect.deleteProperty(dom.window.HTMLElement.prototype, 'clientHeight');
  }
});

test('new records live inside the fixed toolbar and never insert flow ahead of the historical timeline or log', async () => {
  const f = facts(),
    h = harness(f.events, f.tool.sequence);
  await h.render();
  await select('execution:tool');
  await tab('结果');
  await h.setState({ ...h.state(), collapsedNodeIds: ['execution:carrier'] });
  const viewport = document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!;
  await act(() => {
    viewport.scrollTop = 190;
    viewport.dispatchEvent(new dom.window.Event('scroll', { bubbles: true }));
  });
  const before = structuredClone(h.state());
  const reads = h.opened.length;
  const panel = document.querySelector('.trajectory-panel')!;
  const children = [...panel.children];
  const rowIds = [...document.querySelectorAll<HTMLElement>('[data-trajectory-row]')].map(
    (row) => row.dataset.trajectoryRow,
  );
  expect(panel.querySelector('.trajectory-new-records')).toBeNull();
  expect(h.latestReturns()).toBe(0);
  for (const hint of [true, false, true]) {
    await h.render(false, false, hint);
    expect([...panel.children]).toEqual(children);
    expect(
      [...document.querySelectorAll<HTMLElement>('[data-trajectory-row]')].map(
        (row) => row.dataset.trajectoryRow,
      ),
    ).toEqual(rowIds);
    expect(h.state()).toEqual(before);
    expect(document.querySelector<HTMLElement>('[aria-label="轨迹事件树"]')!.scrollTop).toBe(190);
    expect(h.opened).toHaveLength(reads);
    expect(h.latestReturns()).toBe(0);
    const button = panel.querySelector<HTMLButtonElement>('.trajectory-new-records');
    expect(button !== null).toBe(hint);
    if (hint) {
      expect(button!.closest('.trajectory-toolbar')).toBe(panel.firstElementChild);
      expect(button!.textContent).toBe('返回最新');
      expect(button!.title).toContain('当前阅读位置保持不变');
      expect(
        panel.querySelector('.trajectory-toolbar [role="status"].sr-only')?.textContent,
      ).toContain('有新的执行记录');
    }
  }
  await act(() => panel.querySelector<HTMLButtonElement>('.trajectory-new-records')!.click());
  expect(h.latestReturns()).toBe(1);
  expect(h.state()).toEqual(before);
  expect(h.opened).toHaveLength(reads);
});
