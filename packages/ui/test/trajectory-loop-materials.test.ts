import { expect, test } from 'bun:test';
import {
  projectTrajectory,
  type TrajectoryEvent,
  trajectoryEventSchema,
} from '@kite-ai/trajectory';
import { loopPartLabel, loopPartSnippet } from '../src/desktop/trajectory/loop-materials';
import { buildTrajectoryTree } from '../src/desktop/trajectory/tree';
import { buildTrajectoryWorkbenchIndex } from '../src/desktop/trajectory/workbench';
import { trajectoryRequestUserMessages } from '../src/desktop/trajectory/workbench-details';

function fixture(kind: 'system' | 'input' | 'thinking' | 'reply') {
  const event = trajectoryEventSchema.parse({
    schema: 'kite.trajectory',
    schemaVersion: 1,
    eventId: `te_${'1'.repeat(64)}`,
    sequence: '1',
    origin: { storeId: 'store', cursor: '1' },
    sessionId: 's',
    workspaceId: 'w',
    runId: 'run',
    kind: 'model',
    executionId: 'm',
    phase: 'completed',
    sourceEventType: 'execution.finished',
    sourceRecordRevision: '1',
    recordedStatus: 'succeeded',
    occurredAt: 1,
    identityConfidence: 'verified_origin',
    attributes: {},
    evidenceRefs: [
      {
        kind: kind === 'system' || kind === 'input' ? 'model_input' : 'model_output',
        evidenceId: 'body',
        contentVersion: 'original-version',
        availability: 'available',
        mediaType: 'application/json',
      },
    ],
  });
  const projection = projectTrajectory([event], { atCursor: '1', completePrefix: true });
  const index = buildTrajectoryWorkbenchIndex(projection, buildTrajectoryTree(projection, []), {
    loopParts: true,
  });
  return index.rows.find((row) => row.virtualPart?.kind === kind)!;
}

test('saved stages have stable labels from event facts before any detail is opened', () => {
  for (const [kind, label] of [
    ['system', '系统提示词'],
    ['input', '本次请求上下文'],
    ['thinking', '思考'],
    ['reply', '本次输出'],
  ] as const) {
    const row = fixture(kind);
    expect(loopPartLabel(row)).toBe(label);
    expect(loopPartSnippet(row)).toBe('');
  }
});

test('user context omits only the current captured session-files occurrence and content-free blocks', () => {
  const id = 'session-output:session-files:s';
  const content = '{"kind":"session_files","files":[],"outputDirectory":"/saved/outputs"}';
  const historyCopy = { role: 'user', content, sourceIds: [id] };
  const pasted = { role: 'user', content };
  const image = { role: 'user', content: '', images: [{ mediaType: 'image/png', data: 'saved' }] };
  const call = { role: 'user', content: '', toolCalls: [{ id: 'saved-call' }] };
  const messages: Record<string, unknown>[] = [
    { role: 'user', content: '你好' },
    historyCopy,
    pasted,
    { role: 'user', content: '' },
    { role: 'user', content: ' \n\t' },
    image,
    call,
    { role: 'user', content, sourceIds: [id] },
    { role: 'user', content: '', sourceIds: ['runtime.kernel:s'] },
  ];
  const data = {
    request: { messages, tools: [] },
    metadata: {
      context: {
        transformationId: 'kite.model-request',
        transformationVersion: '2',
        messageOrder: 'request.messages',
        sourceOrder: 'request.messages[].sourceIds',
        sources: [{ id, digest: 'captured-digest' }],
      },
    },
  };
  const original = structuredClone(data);
  const event = fixture('input').virtualPart!.targets[0]!.event;
  const shown = () => [...trajectoryRequestUserMessages(data, { event, complete: true })];
  expect(shown()).toEqual([messages[0]!, historyCopy, pasted, image, call]);
  expect(data).toEqual(original);
  messages.splice(0, messages.length, image, { role: 'user', content, sourceIds: [id] });
  expect(shown()).toEqual([image]);
});

test('incomplete, legacy, foreign or unmarked context is preserved rather than guessed from JSON text', () => {
  const id = 'host:session-files:s';
  const message = { role: 'user', content: '{"kind":"session_files"}', sourceIds: [id] };
  const context = {
    transformationId: 'kite.model-request',
    transformationVersion: '2',
    messageOrder: 'request.messages',
    sourceOrder: 'request.messages[].sourceIds',
    sources: [{ id, digest: 'captured-digest' }],
  };
  const data = { request: { messages: [message], tools: [] }, metadata: { context } };
  const event = fixture('input').virtualPart!.targets[0]!.event;
  expect([...trajectoryRequestUserMessages(data, { event, complete: true })]).toEqual([]);
  expect([...trajectoryRequestUserMessages(data)]).toEqual([message]);
  expect([...trajectoryRequestUserMessages(data, { event, complete: false })]).toEqual([message]);
  for (const other of [
    { ...event, sessionId: 'other-session' },
    { ...event, identityConfidence: 'legacy_local' } as unknown as TrajectoryEvent,
  ])
    expect([...trajectoryRequestUserMessages(data, { event: other, complete: true })]).toEqual([
      message,
    ]);
  for (const change of [
    { transformationId: 'unknown' },
    { transformationVersion: 'future' },
    { messageOrder: 'unknown' },
    { sourceOrder: 'unknown' },
    { sources: [] },
    { sources: [{ id: 'host:session-files:other-session', digest: 'other' }] },
  ])
    expect([
      ...trajectoryRequestUserMessages(
        { ...data, metadata: { context: { ...context, ...change } } },
        { event, complete: true },
      ),
    ]).toEqual([message]);
  for (const sourceIds of [[], ['unmarked'], [id, 'another-source']])
    expect([
      ...trajectoryRequestUserMessages(
        { ...data, request: { messages: [{ ...message, sourceIds }], tools: [] } },
        { event, complete: true },
      ),
    ]).toEqual([{ ...message, sourceIds }]);
});

test('only the current captured Planning runtime occurrence is omitted; earlier history and pasted runtime text remain', () => {
  const id = 'builtin.planning:runtime:run';
  const content = '<runtime-state source="runtime.kernel">x</runtime-state>';
  const history = { role: 'user', content, sourceIds: [id] };
  const pasted = { role: 'user', content };
  const image = { role: 'user', content: '', images: [{ mediaType: 'image/png', data: 'saved' }] };
  const data = {
    request: {
      messages: [
        { role: 'user', content: '你好' },
        history,
        pasted,
        image,
        { role: 'user', content, sourceIds: [id] },
      ],
      tools: [],
    },
    metadata: {
      context: {
        transformationId: 'kite.model-request',
        transformationVersion: '2',
        messageOrder: 'request.messages',
        sourceOrder: 'request.messages[].sourceIds',
        sources: [{ id, digest: 'saved-runtime-digest' }],
      },
    },
  };
  const event = fixture('input').virtualPart!.targets[0]!.event;
  const original = structuredClone(data);
  expect([...trajectoryRequestUserMessages(data, { event, complete: true })]).toEqual(
    data.request.messages.slice(0, -1),
  );
  expect(data).toEqual(original);
  for (const other of [
    { ...event, runId: 'other-run' },
    { ...event, runId: undefined },
    { ...event, identityConfidence: 'legacy_local' } as unknown as TrajectoryEvent,
  ])
    expect([...trajectoryRequestUserMessages(data, { event: other, complete: true })]).toEqual(
      data.request.messages,
    );
  expect([...trajectoryRequestUserMessages(data, { event, complete: false })]).toEqual(
    data.request.messages,
  );
  const noSource = { ...data, metadata: { context: { ...data.metadata.context, sources: [] } } };
  expect([...trajectoryRequestUserMessages(noSource, { event, complete: true })]).toEqual(
    data.request.messages,
  );
});
