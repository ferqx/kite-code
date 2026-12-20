import type { Command, Interaction, SessionView } from '@kite-ai/client';
import type { TuiPort, TuiSnapshot } from '../../../src/tui';

export function snapshot(id = 'a', active = true): TuiSnapshot {
  return {
    storeId: 'store',
    view: {
      storeId: 'store',
      snapshotCursor: '1',
      session: {
        id,
        workspaceId: 'w',
        parentSessionId: null,
        rootSessionId: id,
        title: id,
        controlRevision: '0',
        contextSelectionId: 'selection',
        nextSeq: '1',
        deletedAt: null,
      },
      runs: active
        ? [
            {
              id: 'run',
              sessionId: id,
              originCommandId: 'original',
              originStoreId: 'store',
              status: 'waiting_execution',
              isActive: true,
              createdAt: 1,
              finishedAt: null,
              reason: null,
            },
          ]
        : [],
      executions: [],
      messages: [],
    } as SessionView,
    messages: [
      {
        id: 'message',
        sessionId: id,
        runId: active ? 'run' : null,
        seq: '1',
        status: 'complete',
        role: 'assistant',
        content: 'full正文尾部\u001b[2J',
      },
    ],
    interactions: [],
  };
}
export const command = (id: string, sessionId: string): Command => ({
  id,
  sessionId,
  kind: 'test',
  originStoreId: 'store',
  status: 'accepted',
  receipt: {},
  cancelRequestedAt: null,
});
export function fixture() {
  let next = 0,
    writes: unknown[] = [],
    cancels: unknown[] = [],
    reads = 0;
  const port: TuiPort = {
    storeId: 'store',
    nextCommandId: () => `id${++next}`,
    listSessions: async () => [
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B' },
    ],
    readSession: async (id) => snapshot(id),
    submit: async (id, intent) => {
      writes.push({ id, intent });
      return { ...command(intent.commandId, id), kind: intent.kind };
    },
    answer: async (id, card, intent) => {
      writes.push({ id, card, intent });
      return {
        ...command(intent.commandId, id),
        kind: 'interaction.answer',
        status: 'applied',
        receipt: {
          outcome: 'answer_saved',
          interactionId: card,
          decisionRevision: (BigInt(intent.expectedRevision) + 1n).toString(),
        },
      };
    },
    cancel: async (id, intent) => {
      cancels.push({ id, intent });
      return command(intent.commandId, id);
    },
    getCommand: async (id, session) => {
      reads++;
      return { ...command(id, session), kind: 'run.start' };
    },
  };
  return { port, writes, cancels, reads: () => reads };
}

export const card: Interaction = {
  id: 'card',
  originStoreId: 'store',
  sessionId: 'child',
  presentationSessionId: 'a',
  ancestry: ['a', 'child'],
  runId: 'childrun',
  executionId: 'effect',
  attempt: 1,
  kind: 'approval',
  definitionId: 'shell',
  definitionVersion: '1',
  inputDigest: 'hash',
  policyRevision: 'p',
  requiredRefs: [],
  request: {
    options: [
      { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
      {
        optionId: 'scope-example',
        kind: 'scope',
        presentation: {
          label: '本 Session 相同命令',
          details: ['仅限此会话的完整相同命令、环境与执行范围'],
        },
      },
    ],
  },
  answer: null,
  revision: '7',
  acceptedDecisionRevision: null,
  state: 'pending',
};
