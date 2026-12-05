import { expect, test } from 'bun:test';
import { type AgentClient, ClientError, type StartCommandRequest } from '@kite-ai/client';
import type { StartupWorktreeAttemptView } from '@kite-ai/service/paired';
import { callerDigest, type NativeCallerJournal } from '../electron/caller-journal';
import {
  NativeConversationWorktrees,
  type StartupWorktreePort,
} from '../electron/conversation-worktree';
import { inputFileImportId, worktreeAttachmentId } from '../electron/input-files';
import type { NativeWorktreeStart, PrivateData } from '../electron/private-data';
import type { NativeRequest } from '../src/native-bridge';

function request(
  commandId = 'first-input',
): Extract<NativeRequest, { method: 'conversation.send' }> {
  return {
    method: 'conversation.send',
    generation: 1,
    preparationRevision: 1,
    creation: {
      expectedStoreId: 'store',
      commandId: 'creation',
      sessionId: 'session',
      workspaceId: 'workspace',
      title: '',
    },
    intent: { kind: 'run.start', expectedStoreId: 'store', commandId, content: 'draft' },
    worktree: { branch: 'topic' },
  };
}

function fixture() {
  const prepared: string[] = [];
  const submitted: string[] = [];
  const stoppedAfterHandoff: string[] = [];
  const saved = new Map<string, NativeWorktreeStart>();
  const attempts = new Map<string, StartupWorktreeAttemptView>();
  const files = new Map<string, 'prepared' | 'released' | 'bound'>();
  const lookedUpFiles: string[] = [];
  const releasedFiles: string[] = [];
  const reservedContents: Array<string | undefined> = [];
  let reserves = 0;
  let loseReserveReceipt = false;
  let loseReleaseReceipt = false;
  const client = {
    serverInfo: { storeId: 'store' },
    async getInputFileImport(sessionId: string, id: string) {
      expect(sessionId).toBe('session');
      lookedUpFiles.push(id);
      const state = files.get(id);
      if (!state) throw new ClientError('input_file_not_found', undefined, 404);
      return { id, sessionId, originStoreId: 'store', state };
    },
    async releaseInputFileImport(sessionId: string, id: string) {
      expect(sessionId).toBe('session');
      expect(files.get(id)).toBe('prepared');
      releasedFiles.push(id);
      files.set(id, 'released');
      if (loseReleaseReceipt) throw new ClientError('network_outcome_unknown');
      return { id, sessionId, originStoreId: 'store', state: 'released' };
    },
  } as unknown as AgentClient;
  const data = {
    read: (scope) => ({ ...scope, revision: 1, id: 'draft', content: 'draft' }),
    save: (scope, revision, content) => ({ ...scope, revision, id: 'draft', content }),
    worktreeStarts: () => [...saved.values()],
    saveWorktreeStart: (entry) => {
      const id = entry.request.intent.commandId;
      const previous = saved.get(id);
      if (previous && callerDigest(previous.request) !== callerDigest(entry.request))
        throw Error('caller_intent_conflict');
      saved.set(id, JSON.parse(JSON.stringify(entry)));
    },
    caller: () => undefined,
  } satisfies Partial<PrivateData>;
  const journal = {
    prepareWorktree: async () => {},
    releaseFirst: () => {},
    lookup: async () => ({ status: 'applied' }),
  } as unknown as NativeCallerJournal;
  const port: StartupWorktreePort = async (input) => {
    if (input.operation === 'lookup') return { attempts: [...attempts.values()] };
    if (input.operation === 'reserve') {
      reserves++;
      reservedContents.push(input.content);
      const row: StartupWorktreeAttemptView = {
        storeId: input.expectedStoreId,
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        creationCommandId: input.creationCommandId,
        commandId: input.commandId,
        startBranch: input.startBranch,
        phase: 'reserved',
        revision: '1',
      };
      attempts.set(row.commandId, row);
      if (loseReserveReceipt) throw new ClientError('network_outcome_unknown');
      return { attempts: [row] };
    }
    const row = attempts.get(input.commandId)!;
    if (input.operation === 'cancel' && row.phase === 'accepted') {
      stoppedAfterHandoff.push(input.commandId);
      return { attempts: [row] };
    }
    if (input.operation === 'submit') submitted.push(input.commandId);
    const updated: StartupWorktreeAttemptView = {
      ...row,
      phase: input.operation === 'submit' ? 'creating' : 'cancelled',
      revision: String(Number(row.revision) + 1),
    };
    attempts.set(updated.commandId, updated);
    return { attempts: [updated] };
  };
  const open = (
    prepare = async (entry: NativeWorktreeStart): Promise<StartCommandRequest> => {
      prepared.push(entry.request.intent.commandId);
      return entry.request.intent;
    },
    notify = () => {},
  ) =>
    new NativeConversationWorktrees(
      client,
      port,
      () => data as unknown as PrivateData,
      () => journal,
      prepare,
      notify,
    );
  return {
    open,
    submitted,
    attempts,
    prepared,
    reservedContents,
    files,
    lookedUpFiles,
    releasedFiles,
    saved,
    stoppedAfterHandoff,
    loseReserve: () => {
      loseReserveReceipt = true;
    },
    loseRelease: () => {
      loseReleaseReceipt = true;
    },
    reserveCount: () => reserves,
  };
}

const importFor = (commandId: string, draftId: string) =>
  inputFileImportId('store', 'session', worktreeAttachmentId(commandId, draftId));

test('looks up a lost reservation after Main restarts and submits the saved input once', async () => {
  const f = fixture();
  const first = f.open();
  f.loseReserve();
  expect(first.send(request()).worktree?.status).toBe('creating');
  await first.refresh();
  expect(f.submitted).toEqual([]);
  await first.close();

  const reopened = f.open();
  try {
    await reopened.refresh();
    expect(f.reserveCount()).toBe(1);
    expect(f.prepared).toEqual(['first-input']);
    expect(f.submitted).toEqual(['first-input']);
    expect(reopened.state().worktreePreparation?.draft.content).toBe('draft');
    expect(reopened.state().worktreePreparation?.result.creation?.input.sessionId).toBe('session');
  } finally {
    await reopened.close();
  }
});

test('cancel during attachment preparation prevents submit and allows a fresh attempt in the same session', async () => {
  const f = fixture();
  const started = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const firstId = importFor('first-input', 'draft-file');
  const retryId = importFor('retry-input', 'draft-file');
  const publishedSessions: string[] = [];
  let prepareCalls = 0;
  const host = f.open(
    async (entry) => {
      if (++prepareCalls === 1) {
        started.resolve();
        await ready.promise;
      }
      f.files.set(importFor(entry.request.intent.commandId, 'draft-file'), 'prepared');
      return entry.request.intent;
    },
    () => {
      const sessionId = host.state().worktreePreparation?.result.creation?.input.sessionId;
      if (sessionId) publishedSessions.push(sessionId);
    },
  );
  try {
    host.send({ ...request(), fileIds: ['draft-file'], attachmentRevision: 1 });
    await started.promise;
    expect(f.reservedContents).toEqual(['draft']);
    expect(publishedSessions).toEqual(['session']);
    expect(f.submitted).toEqual([]);
    expect(host.cancel('first-input').worktree?.status).toBe('cancelling');
    expect(f.lookedUpFiles).toEqual([]);
    ready.resolve();
    await host.refresh();
    await host.refresh();
    await host.refresh();
    expect(f.submitted).toEqual([]);
    expect(host.state().worktreePreparation?.result.worktree?.status).toBe('cancelled');
    expect(f.releasedFiles).toEqual([firstId]);
    expect(f.files.get(firstId)).toBe('released');
    expect(host.state().worktreePreparation?.draft.content).toBe('draft');

    host.send({ ...request('retry-input'), fileIds: ['draft-file'], attachmentRevision: 1 });
    await host.refresh();
    expect(f.submitted).toEqual(['retry-input']);
    expect(f.attempts.get('retry-input')?.sessionId).toBe('session');
    expect(f.files.get(retryId)).toBe('prepared');
    expect(f.releasedFiles).toEqual([firstId]);
    expect(host.state().conversationWorktrees?.map((row) => row.status)).toEqual([
      'cancelled',
      'creating',
    ]);
  } finally {
    ready.resolve();
    await host.close();
  }
});

test('a failed worktree retries a lost release by the original persisted import, with missing files ignored', async () => {
  const f = fixture();
  const originalId = importFor('first-input', 'draft-file');
  const missingId = importFor('first-input', 'missing-file');
  const unrelatedId = importFor('other-original', 'draft-file');
  f.files.set(originalId, 'prepared');
  f.files.set(unrelatedId, 'prepared');
  f.loseRelease();
  const host = f.open();
  try {
    host.send({ ...request(), fileIds: ['draft-file', 'missing-file'], attachmentRevision: 1 });
    await host.refresh();
    const row = f.attempts.get('first-input')!;
    f.attempts.set('first-input', { ...row, phase: 'failed', revision: '9' });
    await host.refresh();
    expect(f.releasedFiles).toEqual([originalId]);
    expect(host.state().worktreePreparation?.result.worktree?.status).toBe('cleaning');
    expect(f.saved.get('first-input')?.settled).toBeUndefined();
  } finally {
    await host.close();
  }

  const reopened = f.open();
  try {
    await reopened.refresh();
    expect(reopened.state().worktreePreparation?.result.worktree?.status).toBe('failed');
    expect(reopened.state().worktreePreparation?.draft.content).toBe('draft');
    expect(f.lookedUpFiles).toEqual([originalId, originalId, missingId]);
    expect(f.releasedFiles).toEqual([originalId]);
    expect(f.files.get(unrelatedId)).toBe('prepared');
    expect(f.saved.get('first-input')?.fileImportsReleased).toBe(true);
  } finally {
    await reopened.close();
  }
});

test('a cold Main releases the exact prepared import from a previously settled failure', async () => {
  const f = fixture();
  const id = importFor('first-input', 'draft-file');
  const first = f.open();
  try {
    first.send({ ...request(), fileIds: ['draft-file'], attachmentRevision: 1 });
    await first.refresh();
  } finally {
    await first.close();
  }

  const old = f.saved.get('first-input')!;
  const row = f.attempts.get('first-input')!;
  f.saved.set('first-input', { ...old, terminal: 'failed', settled: true });
  f.attempts.set('first-input', { ...row, phase: 'failed', revision: '9' });
  f.files.set(id, 'prepared');

  const reopened = f.open();
  try {
    await reopened.refresh();
    expect(reopened.state().worktreePreparation?.result.worktree?.status).toBe('failed');
    expect(reopened.state().worktreePreparation?.draft.content).toBe('draft');
    expect(f.releasedFiles).toEqual([id]);
    expect(f.saved.get('first-input')?.fileImportsReleased).toBe(true);
  } finally {
    await reopened.close();
  }
});

test('a stop clicked before the renderer saw handoff follows the original input after settlement', async () => {
  const f = fixture();
  const host = f.open();
  try {
    host.send({ ...request(), fileIds: ['draft-file'], attachmentRevision: 1 });
    await host.refresh();
    const row = f.attempts.get('first-input')!;
    f.attempts.set('first-input', { ...row, phase: 'accepted', revision: '9' });
    const originalId = importFor('first-input', 'draft-file');
    f.files.set(originalId, 'bound');
    await host.refresh();
    expect(host.state().worktreePreparation).toBeUndefined();
    expect(host.cancel('first-input').worktree?.status).toBe('created');
    await host.refresh();
    await host.refresh();
    expect(f.stoppedAfterHandoff).toEqual(['first-input']);
    expect(host.state().conversationWorktrees?.[0]?.status).toBe('created');
    expect(f.lookedUpFiles).toEqual([]);
    expect(f.releasedFiles).toEqual([]);
    expect(f.files.get(originalId)).toBe('bound');
  } finally {
    await host.close();
  }
});
