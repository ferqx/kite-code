import type { Execution, Message, SessionView } from '@kite-ai/client';
import type { TuiSnapshot } from '../../../src/tui/controller';

export const execution = (id: string, extra: Partial<Execution> = {}): Execution => ({
  id,
  originStoreId: 'store',
  sessionId: 'parent',
  runId: 'run',
  rootWorkCommandId: 'work',
  rootWorkSeq: '1',
  kind: 'tool',
  definitionId: 'builtin.files/files.read',
  definitionVersion: '1',
  status: 'succeeded',
  result: { content: 'original body' },
  resultRevision: '1',
  cancelRequestedAt: null,
  parentExecutionId: null,
  childSessionId: null,
  ...extra,
});
export const message = (id: string, seq: string, extra: Partial<Message> = {}): Message => ({
  id,
  seq,
  sessionId: 'parent',
  runId: 'run',
  role: 'assistant',
  status: 'complete',
  content: 'original',
  ...extra,
});
export const view = (id = 'parent', extra: Partial<SessionView> = {}): SessionView => ({
  storeId: 'store',
  snapshotCursor: '1',
  session: {
    id,
    workspaceId: 'w',
    parentSessionId: id === 'parent' ? null : 'parent',
    rootSessionId: 'parent',
    title: id,
    controlRevision: '1',
    contextSelectionId: 'selection',
    nextSeq: '30',
    deletedAt: null,
  },
  runs: [
    {
      id: 'run',
      sessionId: 'parent',
      originStoreId: 'store',
      originCommandId: 'work',
      status: 'running',
      isActive: true,
      createdAt: 1,
      finishedAt: null,
      reason: null,
      configuration: {},
    },
  ],
  executions: [],
  messages: [],
  ...extra,
});
export const snapshot = (executions: Execution[], messages: Message[] = []): TuiSnapshot => ({
  storeId: 'store',
  view: view('parent', { executions }),
  messages,
  interactions: [],
});
