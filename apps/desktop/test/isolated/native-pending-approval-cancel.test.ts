import { expect, test } from 'bun:test';
import {
  canonicalCallerCommandRequest,
  type Command,
  type Execution,
  type Interaction,
} from '@kite-ai/client';
import { callerTextDigest, NativeCallerJournal } from '../../electron/caller-journal';
import { client } from '../native-caller/fixture';
import { memoryPrivateData } from '../private-data.fixture';

for (const sessionId of ['s', 'child'])
  test(`runless browser approval cancellation preserves exact execution scope (${sessionId})`, async () => {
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
      definitionId: 'browser.open',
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
      kind: 'tool',
      definitionId: 'browser.open',
      definitionVersion: '1',
      status: 'planned',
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
    let calls = 0;
    port.cancelExecution = async (id, request) => {
      calls++;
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
    const journal = new NativeCallerJournal(port, memoryPrivateData());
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
    expect(calls).toBe(0);
    const row = await journal.prepareApprovalStop(card, 'stop-original', () => {});
    expect(row.intent.scope.sessionId).toBe(sessionId);
    expect(row.intent.target).toEqual({ kind: 'execution', id: execution.id });
    expect(await journal.submit('stop-original')).toMatchObject({ status: 'applied' });
    expect(calls).toBe(1);
  });
