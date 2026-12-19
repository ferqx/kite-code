import { expect, test } from 'bun:test';
import type { Execution, Message as SavedMessage } from '@kite-ai/client';
import type { Message } from '@kite-ai/ui/desktop';
import type { NativeAgentActivity } from '../src/native-agent-activity';
import {
  nativeAgentCreationBatches,
  nativeAgentGroupSteps,
  projectNativeAgentGroups,
} from '../src/native-agent-groups';
import { nativeToolPresentationKey } from '../src/native-tool-messages';
import type { NativeToolMessageFact } from '../src/tool-messages-bridge';

type WorkStatus = NonNullable<NativeAgentActivity['childAgent']['workStatus']>;

function child(name: string, workStatus: WorkStatus = 'running') {
  const row: Message = {
    id: `spawn-${name}`,
    presentationKey: `spawn-key-${name}`,
    turnId: 'turn',
    role: 'tool',
    text: '',
    settled: true,
    toolName: 'spawn_agent',
  };
  const activity: NativeAgentActivity = {
    sourceTool: { id: row.id, definitionId: 'task.spawn', definitionVersion: '1' },
    parentRunId: 'run',
    executionId: `carrier-${name}`,
    sessionId: `child-${name}`,
    parentSessionId: 'root',
    storeId: 'store',
    started: true,
    childAgent: { identity: `child-${name}`, name, workStatus },
  };
  return { row, activity };
}

function wait(id: string, options: Partial<Message> = {}): Message {
  return {
    id,
    turnId: 'turn',
    role: 'tool',
    text: '',
    settled: true,
    toolName: 'wait_agent_events',
    ...options,
  };
}

function receipt(
  row: Message,
  fields: Pick<NativeToolMessageFact, 'agentWaitDispatchIds' | 'agentWaitCompletions'> = {},
) {
  const executionId = `execution-${row.id}`;
  const original: SavedMessage = {
    id: row.id,
    sessionId: 'root',
    runId: 'run',
    role: 'tool',
    seq: '12',
    status: 'complete',
    content: '',
    sourceIds: [executionId],
  };
  const fact: NativeToolMessageFact = {
    messageId: original.id,
    executionId,
    definitionId: 'task.events',
    definitionVersion: '1',
    status: 'succeeded',
    resultRevision: '1',
    ...fields,
  };
  return { original, fact };
}

function project(
  rows: readonly Message[],
  children: readonly ReturnType<typeof child>[],
  receipts: readonly ReturnType<typeof receipt>[] = [],
  liveWaitTargets = new Map<string, readonly string[]>(),
) {
  const activities = new Map(children.map(({ row, activity }) => [row.id, activity]));
  const original = new Map(receipts.map(({ original, fact }) => [original.id, { original, fact }]));
  return projectNativeAgentGroups(rows, {
    activityFor: ({ id }) => activities.get(id),
    factFor: ({ id }) => original.get(id)?.fact,
    messageFor: ({ id }) => original.get(id)?.original,
    liveWaitTargets,
  });
}

test('sent guidance stays at its tool location without counting as a new dispatch', () => {
  const original = child('reconciliation', 'succeeded');
  const laterChild = child('second');
  const later = {
    ...laterChild,
    row: { ...laterChild.row, toolName: 'follow_up_agent', turnId: 'later-turn' },
  };
  later.activity.sessionId = original.activity.sessionId;
  later.activity.sourceTool.definitionId = 'task.follow_up';
  const guidance = {
    ...original,
    row: { ...original.row, id: 'guidance', toolName: 'follow_up_agent', turnId: 'guidance-turn' },
  };
  const originalReceipt = receipt(original.row);
  Object.assign(originalReceipt.fact, {
    definitionId: 'task.spawn',
    executionId: original.activity.sourceTool.id,
  });
  const laterReceipt = receipt(later.row);
  Object.assign(laterReceipt.fact, {
    definitionId: 'task.follow_up',
    executionId: later.activity.sourceTool.id,
  });
  const guidanceReceipt = receipt(guidance.row);
  guidanceReceipt.fact.definitionId = 'task.follow_up';
  guidanceReceipt.fact.agentControl = {
    kind: 'follow_up',
    mode: 'steer',
    state: 'running',
    childSessionId: original.activity.sessionId,
    dispatchId: original.activity.executionId,
  };
  const result = project(
    [original.row, guidance.row, later.row],
    [original, guidance, later],
    [originalReceipt, guidanceReceipt, laterReceipt],
  );
  expect(result.messages[1]).toBe(guidance.row);
  expect(result.messages[2]).toMatchObject({ id: later.row.id, agentWorkPending: true });
  const paged = project(
    [guidance.row, later.row],
    [guidance, later],
    [guidanceReceipt, laterReceipt],
  );
  expect(paged.messages[0]).toBe(guidance.row);
});

test('two creation batches in one turn keep their waits with the exact dispatches', () => {
  const first = child('a');
  const second = child('b');
  const third = child('c');
  const fourth = child('d');
  const onlyFirstBatch = wait('first-batch-wait');
  const onlySecondBatch = wait('second-batch-wait');
  const crossBatch = wait('cross-batch-wait');
  const unknownTarget = wait('unknown-target-wait');
  const otherTurn = wait('later-turn-wait', { turnId: 'later-turn' });
  const foreignReceipt = wait('foreign-receipt-wait');
  const ambiguousReceipt = receipt(foreignReceipt, { agentWaitDispatchIds: ['carrier-c'] });
  ambiguousReceipt.original.sourceIds = ['different-execution'];
  const thinking: Message = {
    id: 'thought',
    turnId: 'turn',
    role: 'thinking',
    text: '',
    settled: true,
  };
  const result = project(
    [
      first.row,
      second.row,
      thinking,
      third.row,
      fourth.row,
      onlyFirstBatch,
      onlySecondBatch,
      crossBatch,
      unknownTarget,
      otherTurn,
      foreignReceipt,
    ],
    [first, second, third, fourth],
    [
      receipt(onlyFirstBatch, { agentWaitDispatchIds: ['carrier-b'] }),
      receipt(onlySecondBatch, {
        agentWaitCompletions: [{ executionId: 'carrier-d', status: 'succeeded', seq: '18' }],
      }),
      receipt(crossBatch, { agentWaitDispatchIds: ['carrier-a', 'carrier-c'] }),
      receipt(unknownTarget),
      receipt(otherTurn, { agentWaitDispatchIds: ['carrier-a'] }),
      ambiguousReceipt,
    ],
  );
  expect([...result.creationGroups.keys()]).toEqual([
    'creation-group:spawn-key-a',
    'creation-group:spawn-key-c',
  ]);
  expect(
    result.creationGroups.get('creation-group:spawn-key-a')?.children.map(({ row }) => row.id),
  ).toEqual(['spawn-a', 'spawn-b']);
  expect(
    result.creationGroups.get('creation-group:spawn-key-c')?.children.map(({ row }) => row.id),
  ).toEqual(['spawn-c', 'spawn-d']);
  expect([...result.groupedWaits]).toEqual([onlyFirstBatch.id, onlySecondBatch.id]);
  const byId = new Map(result.messages.map((row) => [row.id, row]));
  expect(byId.get(onlyFirstBatch.id)?.presentationOwner).toEqual({
    toolGroupId: 'creation-group:spawn-key-a',
  });
  expect(byId.get(onlySecondBatch.id)?.presentationOwner).toEqual({
    toolGroupId: 'creation-group:spawn-key-c',
  });
  for (const row of [thinking, crossBatch, unknownTarget, otherTurn, foreignReceipt]) {
    expect(byId.get(row.id)).toBe(row);
  }
});

test('adjacent creation attempts keep their first group through exceptional receipts', () => {
  const unknown = child('unknown').row;
  const completed = child('accounting', 'succeeded');
  const rejected = child('invalid').row;
  const failed = child('failed').row;
  const cancelled = child('cancelled').row;
  const rows = [unknown, completed.row, rejected, failed, cancelled];
  const receiptFor = (
    row: Message,
    status: NativeToolMessageFact['status'],
    extra: Pick<
      NativeToolMessageFact,
      'agentDispatchAcceptanceUnknown' | 'agentSpawnInputRejected'
    > = {},
  ): NativeToolMessageFact => ({
    messageId: row.id,
    executionId: `execution-${row.id}`,
    definitionId: 'task.spawn',
    definitionVersion: '1',
    resultRevision: '1',
    status,
    ...extra,
  });
  const settled = [
    receiptFor(unknown, 'failed', { agentDispatchAcceptanceUnknown: true }),
    receiptFor(completed.row, 'succeeded'),
    receiptFor(rejected, 'failed', { agentSpawnInputRejected: { reason: 'nested_message' } }),
    receiptFor(failed, 'failed'),
    receiptFor(cancelled, 'cancelled'),
  ];
  const projectRows = (
    facts: readonly NativeToolMessageFact[],
    activeTurn?: string,
    messages: readonly Message[] = rows,
  ) =>
    projectNativeAgentGroups(messages, {
      activeTurn,
      activityFor: ({ id }) => (id === completed.row.id ? completed.activity : undefined),
      factFor: ({ id }) => facts.find(({ messageId }) => messageId === id),
      messageFor: () => undefined,
      liveWaitTargets: new Map(),
    });

  const id = 'creation-group:spawn-key-unknown';
  const early = projectRows([settled[1]!], 'turn');
  expect(early.creationGroups.get(id)).toMatchObject({
    members: rows,
    expected: 5,
    succeeded: 1,
    pending: true,
  });
  for (const activeTurn of ['turn', undefined]) {
    const projection = projectRows(settled, activeTurn);
    expect([...projection.creationGroups.keys()]).toEqual([id]);
    const group = projection.creationGroups.get(id)!;
    expect(group).toMatchObject({ members: rows, expected: 5, succeeded: 1, pending: false });
    expect(nativeAgentGroupSteps(group).map(({ row, kind }) => [row.id, kind])).toEqual([
      [unknown.id, 'creation'],
      [completed.row.id, 'child'],
      [rejected.id, 'creation'],
      [failed.id, 'creation'],
      [cancelled.id, 'creation'],
    ]);
    expect(
      projection.messages.filter((row) => !row.presentationOwner).map((row) => row.id),
    ).toEqual([id]);
  }
  expect(projectRows(settled, undefined, [unknown]).creationGroups.size).toBe(0);
});

test('saved waits update existing child rows when the directory lags and stay in tool order', () => {
  const first = child('a', 'failed');
  const second = child('b', 'running');
  const initialWait = wait('initial-wait');
  const finalWait = wait('final-wait');
  const bCompleted = {
    executionId: second.activity.executionId,
    status: 'succeeded',
    seq: '27',
  } as const;
  const aFailed = { executionId: first.activity.executionId, status: 'failed', seq: '38' } as const;
  const result = project(
    [first.row, second.row, initialWait, finalWait],
    [first, second],
    [
      receipt(initialWait, { agentWaitCompletions: [bCompleted] }),
      receipt(finalWait, { agentWaitCompletions: [bCompleted, aFailed] }),
    ],
  );
  const steps = nativeAgentGroupSteps(
    result.creationGroups.get(`creation-group:${first.row.presentationKey}`)!,
  );
  expect(steps.map((step) => [step.key, step.kind === 'child' ? step.status : 'wait'])).toEqual([
    ['child:spawn-key-a', 'failed'],
    ['child:spawn-key-b', 'succeeded'],
    [initialWait.id, 'wait'],
    [finalWait.id, 'wait'],
  ]);
});

test('the active wait and its saved receipt share one group and one step through handoff', () => {
  const first = child('a');
  const second = child('b');
  const live = wait('live', { presentationKey: 'wait-key', settled: false, status: 'running' });
  const saved = wait('saved', { presentationKey: live.presentationKey, status: 'completed' });
  const ids = [first.activity.executionId, second.activity.executionId];
  function projectWait(
    row: Message,
    waiting: readonly string[] | undefined,
    receipts: ReturnType<typeof receipt>[] = [],
  ) {
    const result = project(
      [first.row, second.row, row],
      [first, second],
      receipts,
      new Map(waiting ? [[row.id, waiting]] : []),
    );
    expect([...result.groupedWaits]).toEqual([row.id]);
    expect(result.messages.find(({ id }) => id === row.id)?.presentationOwner).toEqual({
      toolGroupId: 'creation-group:spawn-key-a',
    });
    const steps = nativeAgentGroupSteps(
      result.creationGroups.get(`creation-group:${first.row.presentationKey}`)!,
    );
    const waits = steps.filter((step) => step.kind === 'wait');
    expect(waits).toHaveLength(1);
    expect(waits[0]?.key).toBe('wait-key');
    const children = steps.filter((step) => step.kind === 'child');
    expect(children.map(({ key }) => key)).toEqual(['child:spawn-key-a', 'child:spawn-key-b']);
    return children.map(({ status }) => status);
  }
  expect(projectWait(live, ids)).toEqual(['running', 'running']);
  second.activity.childAgent = { ...second.activity.childAgent, workStatus: 'succeeded' };
  expect(projectWait(live, ids)).toEqual(['running', 'succeeded']);
  first.activity.childAgent = { ...first.activity.childAgent, workStatus: 'succeeded' };
  expect(projectWait(saved, ids)).toEqual(['succeeded', 'succeeded']);
  expect(projectWait(saved, undefined, [receipt(saved, { agentWaitDispatchIds: ids })])).toEqual([
    'succeeded',
    'succeeded',
  ]);
});

test('a sealed creation batch owns the first visible Tool through out-of-order receipts and an unsuccessful sibling', () => {
  const turnId = JSON.stringify(['native-run', 'store', 'root', 'run']);
  const originalModel: Execution = {
    id: 'model',
    originStoreId: 'store',
    sessionId: 'root',
    runId: 'run',
    kind: 'model',
    definitionId: 'model',
    definitionVersion: '1',
    status: 'succeeded',
    resultRevision: '1',
    cancelRequestedAt: null,
    result: {
      agentSpawnBatches: [[{ callId: 'call-a' }, { callId: 'call-b', executionId: 'tool-b' }]],
    },
  };
  const makeRow = (letter: string): Message => ({
    id: `live-${letter}`,
    presentationKey: nativeToolPresentationKey('store', 'root', 'run', `tool-${letter}`),
    turnId,
    role: 'tool',
    text: '',
    settled: false,
    toolName: 'spawn_agent',
  });
  const a = makeRow('a');
  const b = makeRow('b');
  const projectBatch = (
    rows: readonly Message[],
    model: Execution,
    facts?: Map<string, NativeToolMessageFact>,
    liveWaitTargets = new Map<string, readonly string[]>(),
  ) =>
    projectNativeAgentGroups(rows, {
      activityFor: () => undefined,
      messageFor: () => undefined,
      factFor: ({ id }) => facts?.get(id),
      liveWaitTargets,
      activeTurn: turnId,
      batches: nativeAgentCreationBatches([model], 'store', 'root'),
    });
  const initial = projectBatch([b], originalModel);
  const groupId = [...initial.creationGroups.keys()][0]!;
  expect(initial.messages.filter((row) => !row.presentationOwner).map(({ id }) => id)).toEqual([
    groupId,
  ]);
  expect(initial.creationGroups.get(groupId!)).toMatchObject({
    expected: 2,
    pending: true,
    creationsSettled: false,
    succeeded: 0,
  });

  const boundModel = {
    ...originalModel,
    result: {
      agentSpawnBatches: [
        [
          { callId: 'call-a', executionId: 'tool-a' },
          { callId: 'call-b', executionId: 'tool-b' },
        ],
      ],
    },
  };
  const savedA = { ...a, id: 'saved-a', settled: true };
  const savedB = { ...b, id: 'saved-b', settled: true };
  const liveWait = wait('live-wait', { turnId, settled: false, status: 'running' });
  const completion = projectBatch(
    [savedB, savedA, liveWait],
    boundModel,
    new Map([
      [
        savedA.id,
        {
          messageId: savedA.id,
          executionId: 'tool-a',
          definitionId: 'task.spawn',
          definitionVersion: '1',
          status: 'failed',
          resultRevision: '1',
        },
      ],
      [
        savedB.id,
        {
          messageId: savedB.id,
          executionId: 'tool-b',
          definitionId: 'task.spawn',
          definitionVersion: '1',
          status: 'succeeded',
          resultRevision: '1',
          agentSpawnDispatchId: 'carrier-b',
        },
      ],
    ]),
    new Map([[liveWait.id, ['carrier-b']]]),
  );
  expect([...completion.creationGroups.keys()]).toEqual([groupId]);
  const group = completion.creationGroups.get(groupId!)!;
  expect(group).toMatchObject({
    pending: false,
    creationsSettled: true,
    succeeded: 1,
    members: [savedA, savedB],
  });
  const steps = nativeAgentGroupSteps(group);
  expect(steps.map(({ row }) => row.id)).toEqual(['saved-a', 'saved-b', liveWait.id]);
  expect(steps.at(-1)).toMatchObject({ kind: 'wait', row: liveWait });
  expect(completion.messages.filter((row) => !row.presentationOwner).map(({ id }) => id)).toEqual([
    groupId,
  ]);
});
