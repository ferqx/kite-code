import { expect, test } from 'bun:test';
import type { Execution, Message } from '@kite-ai/client';
import {
  nativeAgentActivities,
  nativeAgentActivityForSpawn,
  nativeAgentActivityForTool,
  nativeAgentFollowUpName,
  nativeAgentWaitRemaining,
  nativeLiveAgentWaitDispatchIds,
} from '../src/native-agent-activity';
import type { NativeSelection } from '../src/native-bridge';
import { nativeToolPresentationKey } from '../src/native-tool-messages';
import type { NativeToolMessageFact } from '../src/tool-messages-bridge';
import { backgroundItem } from './background-item.fixture';

function fixture(id = 1, toolId = 'spawn', definitionId = 'task.spawn') {
  const item = backgroundItem(id, true);
  item.sourceTool = { id: toolId, definitionId, definitionVersion: '1' };
  item.execution.parentExecutionId = toolId;
  item.childSession!.title = 'Grant review';
  const message: Message = {
    id: `receipt-${toolId}`,
    sessionId: 'root',
    runId: 'parent-run',
    role: 'tool',
    seq: '2',
    status: 'complete',
    content: 'accepted: queued',
    sourceIds: [toolId],
  };
  const fact: NativeToolMessageFact = {
    messageId: message.id,
    executionId: toolId,
    definitionId,
    definitionVersion: '1',
    status: 'succeeded',
    resultRevision: '1',
  };
  return { item, message, fact };
}

test('a confirmed parent wait projects two exact carriers and counts down in the same turn', () => {
  const first = fixture().item;
  const firstCarrier: Execution = { ...first.execution, result: null };
  const second: Execution = {
    ...fixture(2).item.execution,
    childSessionId: 'other-child',
    result: null,
  };
  const unrelated: Execution = { ...fixture(3).item.execution, result: null };
  const wait: Execution = {
    ...firstCarrier,
    id: 'wait',
    kind: 'tool',
    runId: first.run!.id,
    childSessionId: null,
    definitionId: 'task.events',
    status: 'dispatching',
    authorization: { dispatched: true },
    toolInput: { dispatchIds: [first.execution.id, second.id] },
  };
  const selection: NativeSelection = {
    canReadModelOutput: true,
    viewGeneration: 1,
    storeId: 'store',
    session: first.session,
    runs: [first.run!],
    executions: [firstCarrier, second, unrelated, wait],
    interactions: [],
    interactionsAfterId: null,
  };
  const turnId = JSON.stringify(['native-run', 'store', 'root', first.run!.id]);
  const effectiveIds = [firstCarrier.id, second.id];
  const defaultWait = {
    ...wait,
    toolInput: {},
    result: { agentWaitDispatchIds: effectiveIds },
  };
  const defaultSelection = {
    ...selection,
    executions: [firstCarrier, second, unrelated, defaultWait],
  };
  expect(nativeLiveAgentWaitDispatchIds(defaultWait)).toEqual(effectiveIds);
  expect(nativeAgentWaitRemaining(defaultSelection, turnId)).toBe(2);
  expect(nativeLiveAgentWaitDispatchIds({ ...defaultWait, result: null })).toBeUndefined();
  expect(nativeLiveAgentWaitDispatchIds({ ...defaultWait, toolInput: undefined })).toBeUndefined();
  expect(
    nativeLiveAgentWaitDispatchIds({ ...defaultWait, toolInput: { waitMs: 0 } }),
  ).toBeUndefined();
  expect(nativeLiveAgentWaitDispatchIds({ ...defaultWait, status: 'planned' })).toBeUndefined();
  expect(
    nativeLiveAgentWaitDispatchIds({ ...defaultWait, authorization: { dispatched: false } }),
  ).toBeUndefined();
  expect(
    nativeLiveAgentWaitDispatchIds({ ...wait, result: { agentWaitDispatchIds: [unrelated.id] } }),
  ).toEqual(effectiveIds);
  expect(nativeLiveAgentWaitDispatchIds(wait)).toEqual([firstCarrier.id, second.id]);
  expect(
    nativeLiveAgentWaitDispatchIds({
      ...wait,
      toolInput: { dispatchIds: [firstCarrier.id, firstCarrier.id] },
    }),
  ).toBeUndefined();
  expect(
    nativeLiveAgentWaitDispatchIds({
      ...wait,
      toolInput: { dispatchIds: [firstCarrier.id], waitMs: 0 },
    }),
  ).toBeUndefined();
  expect(nativeLiveAgentWaitDispatchIds({ ...wait, definitionVersion: '99' })).toBeUndefined();
  expect(nativeLiveAgentWaitDispatchIds({ ...wait, status: 'succeeded' })).toBeUndefined();
  expect(nativeAgentWaitRemaining(selection, turnId)).toBe(2);
  firstCarrier.status = 'succeeded';
  expect(nativeAgentWaitRemaining(selection, turnId)).toBe(1);
  expect(nativeAgentWaitRemaining(defaultSelection, turnId)).toBe(1);
  expect(nativeAgentWaitRemaining(selection, turnId, (id) => id !== wait.id)).toBeUndefined();
  const otherWait = {
    ...wait,
    id: 'another-wait',
    toolInput: { dispatchIds: [second.id] },
  };
  expect(
    nativeAgentWaitRemaining(
      { ...selection, executions: [...selection.executions, otherWait] },
      turnId,
      (id, runId) => id === otherWait.id && runId === wait.runId,
    ),
  ).toBe(1);
  expect(nativeAgentWaitRemaining({ ...selection, executions: [firstCarrier, wait] }, turnId)).toBe(
    true,
  );
  second.status = 'succeeded';
  expect(nativeAgentWaitRemaining(selection, turnId)).toBeUndefined();
  expect(nativeAgentWaitRemaining(defaultSelection, turnId)).toBeUndefined();
  expect(nativeAgentWaitRemaining(selection, 'other-turn')).toBeUndefined();
});

test('the first work label needs a started carrier of the same Store, parent, Run and Tool', () => {
  const { item } = fixture();
  const key = nativeToolPresentationKey('store', 'root', 'parent-run', 'spawn');
  const activities = () => nativeAgentActivities([item], 'store', 'root');
  const run = item.childRun;
  item.childRun = null;
  expect(nativeAgentActivityForSpawn(activities(), key)).toBeUndefined();
  item.childRun = run;
  expect(nativeAgentActivityForSpawn(activities(), key)?.childAgent.workStatus).toBe('running');
  for (const wrongKey of [
    nativeToolPresentationKey('foreign', 'root', 'parent-run', 'spawn'),
    nativeToolPresentationKey('store', 'other', 'parent-run', 'spawn'),
    nativeToolPresentationKey('store', 'root', 'later-run', 'spawn'),
    nativeToolPresentationKey('store', 'root', 'parent-run', 'other-spawn'),
  ])
    expect(nativeAgentActivityForSpawn(activities(), wrongKey)).toBeUndefined();
  item.execution.status = 'planned';
  expect(nativeAgentActivityForSpawn(activities(), key)).toBeUndefined();
});

test('successful spawn history keeps its identity while reflecting the original carrier status', () => {
  const { item, message, fact } = fixture();
  const project = () =>
    nativeAgentActivityForTool(nativeAgentActivities([item], 'store', 'root'), message, fact)!;
  const original = project();
  expect(original.started).toBe(true);
  expect(original.childAgent).toEqual({
    identity: JSON.stringify(['store', 'child']),
    name: 'Grant review',
    workStatus: item.execution.status,
  });
  for (const status of [
    'planned',
    'dispatching',
    'running',
    'succeeded',
    'failed',
    'cancelled',
    'outcome_unknown',
  ] as const) {
    item.execution.status = status;
    expect(project()).toEqual({
      ...original,
      childAgent: { ...original.childAgent, workStatus: status },
    });
  }
  item.execution.status = original.childAgent.workStatus!;
  item.execution.cancelRequested = true;
  expect(project()).toEqual(original);
  for (const status of [
    'running',
    'waiting_interaction',
    'waiting_execution',
    'cancelling',
    'completed',
    'failed',
    'cancelled',
    'interrupted',
  ] as const) {
    item.childRun!.status = status;
    item.childRun!.isActive = !['completed', 'failed', 'cancelled', 'interrupted'].includes(status);
    expect(project()).toEqual(original);
  }
  item.childRun = null;
  expect(project()).toEqual({ ...original, started: false });
});

test('later work on the same Agent never restarts an earlier spawn or active guidance row', () => {
  const spawn = fixture();
  spawn.item.execution.status = 'succeeded';
  spawn.item.sourceTool!.agentTarget = 'a9007199254740993';
  const followup = fixture(2, 'followup', 'task.follow_up');
  const activities = nativeAgentActivities([spawn.item, followup.item], 'store', 'root');
  expect(nativeAgentFollowUpName(activities, 'a9007199254740993')).toBe('Grant review');
  expect(nativeAgentFollowUpName(activities, 'child')).toBe('Grant review');
  expect(nativeAgentFollowUpName(activities, 'a9007199254740994')).toBeUndefined();
  const first = nativeAgentActivityForTool(activities, spawn.message, spawn.fact)!;
  const second = nativeAgentActivityForTool(activities, followup.message, followup.fact)!;
  expect(first.childAgent).toEqual({
    identity: JSON.stringify(['store', 'child']),
    name: 'Grant review',
    workStatus: 'succeeded',
  });
  expect(second.childAgent).toEqual({
    ...first.childAgent,
    workStatus: followup.item.execution.status,
  });
  expect(first.childAgent.identity).toBe(second.childAgent.identity);
  expect(first.executionId).not.toBe(second.executionId);
  const guidance = fixture(3, 'guidance', 'task.follow_up');
  expect(nativeAgentActivityForTool(activities, guidance.message, guidance.fact)).toBeUndefined();
  for (const definitionId of ['task.message', 'task.list', 'task.events']) {
    const other = fixture(4, 'other', definitionId);
    expect(nativeAgentActivities([other.item], 'store', 'root')).toEqual([]);
  }
});

test('a stop receipt observes only the cancelled original work after the same Agent starts again', () => {
  const original = fixture();
  original.item.execution.status = 'cancelled';
  const later = fixture(2, 'followup', 'task.follow_up');
  const stop = fixture(3, 'stop', 'task.interrupt');
  stop.fact.agentControl = {
    kind: 'interrupt',
    outcome: 'cancel_requested',
    state: 'waiting',
    childSessionId: original.item.childSession!.id,
    dispatchId: original.item.execution.id,
  };
  const activities = nativeAgentActivities([original.item, later.item], 'store', 'root');
  expect(nativeAgentActivityForTool(activities, stop.message, stop.fact)).toMatchObject({
    executionId: original.item.execution.id,
    childAgent: { workStatus: 'cancelled' },
  });
  expect(nativeAgentActivityForTool(activities.slice(1), stop.message, stop.fact)).toBeUndefined();
});

test('an Agent activity cannot come from another run, Store, source, restored receipt or failed Tool', () => {
  const { item, message, fact } = fixture();
  const activities = nativeAgentActivities([item], 'store', 'root');
  expect(
    nativeAgentActivityForTool(activities, { ...message, runId: 'later-run' }, fact),
  ).toBeUndefined();
  expect(
    nativeAgentActivityForTool(activities, { ...message, sourceIds: ['unrelated'] }, fact),
  ).toBeUndefined();
  expect(
    nativeAgentActivityForTool(activities, message, { ...fact, status: 'failed' }),
  ).toBeUndefined();
  expect(
    nativeAgentActivityForTool(activities, message, { ...fact, definitionVersion: '9' }),
  ).toBeUndefined();
  expect(
    nativeAgentActivityForTool(
      activities,
      {
        ...message,
        originMessage: {
          storeId: 'old-store',
          sessionId: 'root',
          runId: 'parent-run',
          messageId: 'old',
        },
      },
      fact,
    ),
  ).toBeUndefined();
  expect(nativeAgentActivities([item], 'other-store', 'root')).toEqual([]);
  expect(nativeAgentActivities([item], 'store', 'other-session')).toEqual([]);
  expect(nativeAgentActivityForTool([...activities, ...activities], message, fact)).toBeUndefined();
  item.childRun!.originCommandId = 'child-start-another-carrier';
  expect(nativeAgentActivities([item], 'store', 'root')).toEqual([]);
});

test('reprojecting historical display preserves the exact operation and navigation target', () => {
  const { item, message, fact } = fixture();
  const fresh = nativeAgentActivities([item], 'store', 'root');
  const stale = nativeAgentActivities([item], 'store', 'root');
  expect(nativeAgentActivityForTool(stale, message, fact)).toEqual(fresh[0]!);
});
