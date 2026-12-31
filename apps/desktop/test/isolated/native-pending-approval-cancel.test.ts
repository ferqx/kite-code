import { expect, test } from 'bun:test';
import {
  ClientError,
  type Command,
  canonicalCallerCommandRequest,
  type Execution,
  type Interaction,
} from '@kite-ai/client';
import { callerTextDigest, NativeCallerJournal } from '../../electron/caller-journal';
import { decodeNativeRequest } from '../../electron/decode-native-request';
import { client } from '../native-caller/fixture';
import { memoryPrivateData } from '../private-data.fixture';

test('only an execution stop can carry a closed approval identity through IPC', () => {
  const approval = { interactionId: 'original', revision: '3' };
  const stop = {
    method: 'caller.prepare' as const,
    generation: 1,
    sessionId: 's',
    approval,
    intent: {
      kind: 'execution.cancel' as const,
      commandId: 'cancel',
      expectedStoreId: 'store',
      executionId: 'original-execution',
    },
  };
  expect(decodeNativeRequest(stop)).toEqual(stop);
  for (const invalid of [
    { ...stop, approval: { ...approval, sessionId: 'child' } },
    { ...stop, approval: { ...approval, revision: '03' } },
    { ...stop, approval: { ...approval, interactionId: '' } },
    {
      ...stop,
      intent: { kind: 'run.start', commandId: 'start', expectedStoreId: 'store', content: 'new' },
    },
  ])
    expect(() => decodeNativeRequest(invalid)).toThrow('invalid_native_request');
});

function approvalFixture(sessionId: string, kind: 'tool' | 'job' = 'tool') {
  const port = client();
  const getView = port.getView.bind(port);
  port.getView = async (id) => {
    const view = await getView(id);
    return id === 'child'
      ? { ...view, session: { ...view.session, parentSessionId: 's', rootSessionId: 's' } }
      : view;
  };
  const card: Interaction = {
    id: 'approval-browser-open',
    originStoreId: 'store',
    sessionId,
    presentationSessionId: 's',
    ancestry: sessionId === 'child' ? ['s', 'child'] : ['s'],
    runId: null,
    executionId: 'original-open',
    kind: 'approval',
    definitionId: kind === 'tool' ? 'browser.open' : 'shell.command',
    definitionVersion: '1',
    attempt: 1,
    inputDigest: 'input',
    policyRevision: 'p1',
    requiredRefs: [],
    request: null,
    answer: null,
    revision: '1',
    acceptedDecisionRevision: null,
    state: 'pending',
  };
  const execution = {
    id: card.executionId,
    sessionId,
    originStoreId: 'store',
    runId: null,
    kind,
    definitionId: card.definitionId,
    definitionVersion: '1',
    status: kind === 'job' ? 'running' : 'planned',
    cancelRequestedAt: null,
    authorization: {
      dispatched: false,
      human: {
        interactionId: card.id,
        state: 'pending',
        revision: '1',
        acceptedDecisionRevision: null,
        accepted: false,
        decision: null,
      },
    },
  } as Execution;
  port.getExecution = async () => execution;
  port.getInteraction = async (id, original) => {
    expect(id).toBe('s');
    expect(original).toBe(card.id);
    return card;
  };
  const calls: string[] = [];
  port.cancelExecution = async (id, request) => {
    calls.push(request.commandId);
    expect(id).toBe(sessionId);
    expect(request.executionId).toBe(card.executionId);
    return {
      id: request.commandId,
      kind: request.kind,
      sessionId: id,
      originStoreId: 'store',
      subjectId: 'local-user',
      status: 'applied',
      cancelRequestedAt: null,
      requestDigest: callerTextDigest(canonicalCallerCommandRequest(request)),
      receipt: {
        kind: 'execution.cancel',
        executionId: request.executionId,
        outcome: 'cancel_requested',
      },
    } as Command;
  };
  const data = memoryPrivateData();
  const reopen = () => new NativeCallerJournal(port, data);
  return { port, card, execution, calls, journal: reopen(), reopen };
}

for (const sessionId of ['s', 'child']) {
  test(`runless browser approval cancellation preserves exact execution scope (${sessionId})`, async () => {
    const { card, execution, calls, journal } = approvalFixture(sessionId);
    await expect(
      journal.prepare(sessionId, {
        kind: 'execution.cancel',
        expectedStoreId: 'store',
        commandId: 'unbound',
        executionId: execution.id,
      }),
    ).rejects.toThrow();
    await expect(
      journal.prepareApprovalStop({ ...card, revision: '2' }, 'stale', () => {}),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
    const row = await journal.prepareApprovalStop(card, 'stop-original', () => {});
    expect(row.intent.scope.sessionId).toBe(sessionId);
    expect(row.intent.target).toEqual({ kind: 'execution', id: execution.id });
    expect(await journal.submit('stop-original')).toMatchObject({ status: 'applied' });
    expect(calls).toEqual(['stop-original']);
  });

  test(`approval stop read failure retires the unsent command before reopen (${sessionId})`, async () => {
    const { port, card, execution, calls, journal, reopen } = approvalFixture(sessionId);
    await journal.prepareApprovalStop(card, 'unsent', () => {});
    port.getExecution = async () => {
      throw Error('lost execution read');
    };
    await expect(journal.submit('unsent')).rejects.toThrow('lost execution read');
    expect(journal.record('unsent')?.phase).toBe('rejected');
    expect(calls).toEqual([]);
    const cold = reopen();
    expect(cold.record('unsent')?.phase).toBe('rejected');
    port.getExecution = async () => execution;
    await cold.prepareApprovalStop(card, 'retry', () => {});
    await Promise.all([cold.submit('retry'), cold.submit('retry')]);
    expect(calls).toEqual(['retry']);
  });

  test(`a cold prepared stop has no new POST authority even after 404 (${sessionId})`, async () => {
    const { port, card, calls, journal, reopen } = approvalFixture(sessionId);
    await journal.prepareApprovalStop(card, 'prepared', () => {});
    port.getCommand = async () => {
      throw new ClientError('command_not_found', undefined, 404);
    };
    const cold = reopen();
    await expect(cold.submit('prepared')).rejects.toMatchObject({ status: 404 });
    expect(cold.record('prepared')?.phase).toBe('unknown');
    await expect(cold.prepareApprovalStop(card, 'replacement', () => {})).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  test(`lost stop response survives reopen and 404 until the original receipt is verified (${sessionId})`, async () => {
    const { port, card, calls, journal, reopen } = approvalFixture(sessionId);
    const send = port.cancelExecution;
    let saved!: Command;
    port.cancelExecution = async (...args) => {
      saved = await send(...args);
      throw Error('lost stop response');
    };
    await journal.prepareApprovalStop(card, 'attempted', () => {});
    await expect(journal.submit('attempted')).rejects.toThrow('lost stop response');
    expect(journal.record('attempted')?.phase).toBe('unknown');
    const cold = reopen();
    const reads: string[] = [];
    port.getCommand = async (id) => {
      reads.push(id);
      if (reads.length === 1) throw new ClientError('command_not_found', undefined, 404);
      if (reads.length === 2) return { ...saved, requestDigest: 'wrong-digest' };
      return saved;
    };
    await expect(cold.submit('attempted')).rejects.toMatchObject({ status: 404 });
    await expect(cold.lookup('attempted')).rejects.toThrow('caller_receipt_unavailable');
    expect(cold.record('attempted')?.phase).toBe('unknown');
    expect(() => cold.clear('attempted')).toThrow();
    await expect(cold.prepareApprovalStop(card, 'duplicate', () => {})).rejects.toThrow();
    expect(cold.record('duplicate')).toBeUndefined();
    expect(await cold.lookup('attempted')).toEqual(saved);
    expect(cold.record('attempted')?.phase).toBe('applied');
    expect(reads).toEqual(['attempted', 'attempted', 'attempted']);
    expect(calls).toEqual(['attempted']);
  });

  for (const kind of ['tool', 'job'] as const)
    for (const change of ['answer', 'new card', 'selection'] as const)
      test(`pending ${kind} stop rechecks the original ${change} before submission (${sessionId})`, async () => {
        const { card, execution, calls, journal } = approvalFixture(sessionId, kind);
        let current = true;
        await journal.prepareApprovalStop(card, 'stale', () => {
          if (!current) throw new ClientError('native_selection_changed');
        });
        const human = execution.authorization!.human!;
        if (change === 'answer') {
          human.state = 'answered';
          human.decision = 'approve';
          human.revision = '2';
        } else if (change === 'new card') human.interactionId = 'replacement';
        else current = false;
        await expect(journal.submit('stale')).rejects.toThrow();
        expect(journal.record('stale')?.phase).toBe('rejected');
        expect(calls).toEqual([]);
      });
}
