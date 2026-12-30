import { expect, test } from 'bun:test';
import {
  startupWorktreeContinuedLocally,
  startupWorktreeContinuingLocally,
} from '@kite-ai/agent/storage';
import { type AgentClient, ClientError, type StartCommandRequest } from '@kite-ai/client';
import type { StartupWorktreeAttemptView } from '@kite-ai/service/paired';
import { callerDigest, type NativeCallerJournal } from '../electron/caller-journal';
import {
  NativeConversationWorktrees,
  type StartupWorktreePort,
} from '../electron/conversation-worktree';
import { inputFileImportId, worktreeAttachmentId } from '../electron/input-files';
import type {
  NativeWorktreeStart,
  PrivateData,
  StoredNativeWorktreeStart,
} from '../electron/private-data';
import type { NativeRequest } from '../src/native-bridge';
import { unexpectedSessionWrites } from './native-request-observation.fixture';

test('cold session audit accepts only the original Store lookup and selected session reconciliation', () => {
  const lookup = {
    method: 'POST',
    path: '/internal/desktop/startup-worktree',
    startup: { operation: 'lookup', expectedStoreId: 'store' },
  };
  const reconcile = { method: 'POST', path: '/v1/sessions/selected/reconcile' };
  const unexpected = [
    { ...lookup, startup: { ...lookup.startup, operation: 'start' } },
    { ...lookup, startup: { ...lookup.startup, expectedStoreId: 'other' } },
    { ...lookup, path: '/v1/sessions' },
    { method: 'POST', path: lookup.path },
    { ...reconcile, path: '/v1/sessions/other/reconcile' },
    { ...reconcile, method: 'DELETE' },
  ];
  expect(
    unexpectedSessionWrites([lookup, reconcile, ...unexpected], 'store', ['selected']),
  ).toEqual(unexpected);
});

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

function fixture(events?: {
  submitted(commandId: string): void;
  cancelled(commandId: string): void;
  cancelReceipt?: Promise<'cancelling' | 'cleaning'>;
}) {
  const prepared: string[] = [];
  const submitted: string[] = [];
  const continuations: Extract<
    Parameters<StartupWorktreePort>[0],
    { operation: 'continueInWorkspace' }
  >[] = [];
  const preparationFailures: Array<{ commandId: string; reason: string }> = [];
  const stoppedAfterHandoff: string[] = [];
  const saved = new Map<string, StoredNativeWorktreeStart>();
  const attempts = new Map<string, StartupWorktreeAttemptView>();
  const files = new Map<string, 'prepared' | 'released' | 'bound'>();
  const lookedUpFiles: string[] = [];
  const releasedFiles: string[] = [];
  const reservedContents: Array<string | undefined> = [];
  const drafts = new Map<string, { content: string; revision: number }>();
  const consumedPreparations: string[] = [];
  let reserves = 0;
  let loseReserveReceipt = false;
  let loseReleaseReceipt = false;
  let loseContinuationReceipt = false;
  let releaseHold: { started: () => void; resume: Promise<void> } | undefined;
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
      releaseHold?.started();
      await releaseHold?.resume;
      files.set(id, 'released');
      if (loseReleaseReceipt) throw new ClientError('network_outcome_unknown');
      return { id, sessionId, originStoreId: 'store', state: 'released' };
    },
  } as unknown as AgentClient;
  const data = {
    read: (scope) => ({
      ...scope,
      id: 'draft',
      ...(drafts.get(scope.rootSessionId) ?? { revision: 1, content: 'draft' }),
    }),
    save: (scope, revision, content) => {
      const draft = { revision: revision + 1, content };
      drafts.set(scope.rootSessionId, draft);
      return { ...scope, id: 'draft', ...draft };
    },
    consumePreparation: (revision, _target, commandId) => {
      const current = drafts.get('new-conversation') ?? { revision: 1, content: 'draft' };
      if (current.revision !== revision) return;
      consumedPreparations.push(commandId);
      drafts.set('new-conversation', { revision: revision + 1, content: '' });
    },
    worktreeStarts: () => [...saved.values()],
    saveWorktreeStart: (entry) => {
      const id = entry.request.intent.commandId;
      const previous = saved.get(id);
      if (previous && callerDigest(previous.request) !== callerDigest(entry.request))
        throw Error('caller_intent_conflict');
      const stored: NativeWorktreeStart = JSON.parse(JSON.stringify(entry));
      saved.set(id, stored);
      return stored;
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
    if (
      input.operation === 'storageList' ||
      input.operation === 'storageInspect' ||
      input.operation === 'storageRemove'
    )
      throw Error('unexpected_storage_request');
    if (input.operation === 'changes') return { attempts: [] };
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
    if (input.operation === 'failPreparation') {
      preparationFailures.push({ commandId: input.commandId, reason: input.reason });
      if (row.phase !== 'reserved') return { attempts: [row] };
      const failed: StartupWorktreeAttemptView = {
        ...row,
        phase: 'failed',
        code: input.reason,
        revision: String(Number(row.revision) + 1),
      };
      attempts.set(failed.commandId, failed);
      return { attempts: [failed] };
    }
    if (input.operation === 'cancel' && row.phase === 'accepted') {
      stoppedAfterHandoff.push(input.commandId);
      return { attempts: [row] };
    }
    if (input.operation === 'continueInWorkspace') {
      continuations.push(input);
      const continued = {
        ...row,
        code: startupWorktreeContinuedLocally,
        revision: String(Number(row.revision) + 1),
      };
      attempts.set(input.commandId, continued);
      if (loseContinuationReceipt) throw new ClientError('network_outcome_unknown');
      return { attempts: [continued] };
    }
    if (input.operation === 'submit') submitted.push(input.commandId);
    const updated: StartupWorktreeAttemptView = {
      ...row,
      phase:
        input.operation === 'submit' ? 'creating' : ((await events?.cancelReceipt) ?? 'cancelled'),
      revision: String(Number(row.revision) + 1),
      ...(input.operation === 'cancel' &&
        input.continuationCommandId && {
          continuationCommandId: input.continuationCommandId,
          code: startupWorktreeContinuingLocally,
        }),
    };
    attempts.set(updated.commandId, updated);
    if (input.operation === 'submit') events?.submitted(input.commandId);
    else events?.cancelled(input.commandId);
    return { attempts: [updated] };
  };
  const open = (
    prepare = async (
      entry: NativeWorktreeStart,
      commandId = entry.request.intent.commandId,
    ): Promise<StartCommandRequest> => {
      prepared.push(commandId);
      return { ...entry.request.intent, commandId };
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
    continuations,
    preparationFailures,
    attempts,
    prepared,
    reservedContents,
    files,
    lookedUpFiles,
    releasedFiles,
    saved,
    stoppedAfterHandoff,
    drafts,
    consumedPreparations,
    loseReserve: () => {
      loseReserveReceipt = true;
    },
    loseRelease: () => {
      loseReleaseReceipt = true;
    },
    loseContinuation: () => {
      loseContinuationReceipt = true;
    },
    holdRelease: () => {
      const started = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      releaseHold = { started: started.resolve, resume: resume.promise };
      return { started: started.promise, resume: resume.resolve };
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
    expect(host.blocksSend('another-session')).toBe(false);
    expect(host.blocksSend('another-session', 1)).toBe(true);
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

    host.send({
      ...request('retry-input'),
      preparationRevision: 2,
      attachmentSessionId: 'session',
      fileIds: ['draft-file'],
      attachmentRevision: 1,
    });
    await host.refresh();
    expect(f.submitted).toEqual(['retry-input']);
    expect(f.attempts.get('retry-input')?.sessionId).toBe('session');
    expect(f.files.get(retryId)).toBe('prepared');
    expect(host.blocksSend('another-session')).toBe(false);
    expect(f.consumedPreparations).toEqual(['first-input']);
    expect(f.releasedFiles).toEqual([firstId]);
    expect(host.state().conversationWorktrees).toMatchObject([
      { status: 'cancelled' },
      { status: 'creating', requestSubmitted: true },
    ]);
    const retry = f.attempts.get('retry-input')!;
    const current = {
      ...retry,
      gitProgressRevision: 2,
      gitCommands: {
        add: ['worktree', 'add'],
        checkout: ['reset'],
        verified: false,
        results: {
          add: {
            exitCode: null,
            stdout: '',
            stderr: 'Preparing',
            truncated: false,
            running: true as const,
          },
        },
      },
    };
    f.attempts.set('retry-input', current);
    await host.refresh();
    expect(
      host.state().conversationWorktrees?.find(({ commandId }) => commandId === 'retry-input')
        ?.gitCommands,
    ).toEqual(current.gitCommands);
    f.attempts.set('retry-input', { ...retry, gitProgressRevision: 1 });
    await host.refresh();
    expect(
      host.state().conversationWorktrees?.find(({ commandId }) => commandId === 'retry-input')
        ?.gitCommands,
    ).toEqual(current.gitCommands);
  } finally {
    ready.resolve();
    await host.close();
  }
});

test('same-session and independent sends can submit during an older failed attachment release', async () => {
  const submitted = Promise.withResolvers<void>();
  const retrySubmitted = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const stops: string[] = [];
  const f = fixture({
    submitted(commandId) {
      if (commandId === 'other-input') submitted.resolve();
      if (commandId === 'retry-input') retrySubmitted.resolve();
    },
    cancelled(commandId) {
      stops.push(commandId);
      if (commandId === 'other-input') cancelled.resolve();
    },
  });
  const release = f.holdRelease();
  const host = f.open();
  try {
    const fileId = importFor('first-input', 'draft-file');
    f.files.set(fileId, 'prepared');
    host.send({ ...request(), fileIds: ['draft-file'], attachmentRevision: 1 });
    await host.refresh();
    const first = f.attempts.get('first-input')!;
    f.attempts.set('first-input', {
      ...first,
      phase: 'failed',
      revision: '8',
      code: 'git_permission_denied',
    });
    void host.refresh();
    await release.started;
    expect(host.cancel('first-input')).toMatchObject({
      code: 'git_permission_denied',
      worktree: { status: 'failed' },
    });
    expect(host.blocksSend('session')).toBe(false);
    expect(host.blocksSend('other-session', 1)).toBe(false);
    expect(host.blocksSend('other-session', 3)).toBe(false);

    const second = request('other-input');
    second.creation = {
      ...second.creation,
      commandId: 'other-creation',
      sessionId: 'other-session',
    };
    second.intent = { ...second.intent, content: 'independent draft' };
    f.drafts.set('new-conversation', { revision: 3, content: second.intent.content });
    host.send({ ...second, preparationRevision: 3 });
    await submitted.promise;
    expect(f.reservedContents).toEqual(['draft', 'independent draft']);
    expect(host.state().worktreePreparations).toMatchObject([
      { creation: { sessionId: 'session' }, result: { commandId: 'first-input' } },
      { creation: { sessionId: 'other-session' }, result: { commandId: 'other-input' } },
    ]);
    expect(host.state().worktreePreparations?.some((entry) => 'draft' in entry)).toBe(false);
    const retryFile = importFor('retry-input', 'draft-file');
    f.files.set(retryFile, 'prepared');
    const retry = request('retry-input');
    retry.intent = { ...retry.intent, content: 'new input in the same session' };
    f.drafts.set('session', { revision: 3, content: retry.intent.content });
    host.send({
      ...retry,
      attachmentSessionId: 'session',
      preparationRevision: 3,
      fileIds: ['draft-file'],
      attachmentRevision: 3,
    });
    await retrySubmitted.promise;
    expect(f.attempts.get('retry-input')?.sessionId).toBe(first.sessionId);
    expect(f.saved.get('first-input')?.settled).toBeUndefined();
    expect(host.cancel('other-input').worktree?.status).toBe('cancelling');
    await cancelled.promise;
    expect(stops).toEqual(['other-input']);
    expect(f.files.get(fileId)).toBe('prepared');
    release.resume();
    await host.refresh();
    expect(f.files.get(fileId)).toBe('released');
    expect(f.files.get(retryFile)).toBe('prepared');
  } finally {
    release.resume();
    await host.close();
  }
});

for (const cancelledPhase of ['cancelling', 'cleaning'] as const) {
  test(`a fresh send follows confirmed cancellation during Service ${cancelledPhase}`, async () => {
    const cancelReceipt = Promise.withResolvers<'cancelling' | 'cleaning'>();
    const stops: string[] = [];
    const f = fixture({
      submitted: () => {},
      cancelled: (commandId) => stops.push(commandId),
      cancelReceipt: cancelReceipt.promise,
    });
    const host = f.open();
    try {
      const firstFile = importFor('first-input', 'draft-file');
      const retryFile = importFor('retry-input', 'draft-file');
      f.files.set(firstFile, 'prepared');
      f.files.set(retryFile, 'prepared');
      host.send({ ...request(), attachmentRevision: 1, fileIds: ['draft-file'] });
      await host.refresh();
      const retry = {
        ...request('retry-input'),
        preparationRevision: 3,
        attachmentSessionId: 'session',
        attachmentRevision: 1,
        fileIds: ['draft-file'],
      };
      retry.intent = { ...retry.intent, content: 'new input after cancellation' };
      f.drafts.set('session', { revision: 3, content: retry.intent.content });

      expect(host.cancel('first-input').worktree?.status).toBe('cancelling');
      expect(() => host.send(retry)).toThrow('conversation_submission_pending');
      cancelReceipt.resolve(cancelledPhase);
      await host.refresh();
      expect(host.state().worktreePreparation?.result.worktree?.status).toBe('cancelled');
      expect(host.blocksSend('session')).toBe(false);
      expect(f.saved.get('first-input')?.settled).toBeUndefined();

      host.send(retry);
      await host.refresh();
      expect(f.reservedContents).toEqual(['draft', retry.intent.content]);
      expect(f.attempts.get('retry-input')?.sessionId).toBe('session');
      const old = f.attempts.get('first-input')!;
      expect(old.phase).toBe(cancelledPhase);
      expect(f.releasedFiles).toEqual([]);
      expect(stops).toEqual(['first-input']);
      f.attempts.set('first-input', { ...old, phase: 'cancelled', revision: '9' });
      await host.refresh();
      expect(f.releasedFiles).toEqual([firstFile]);
      expect(f.files.get(retryFile)).toBe('prepared');
      expect(host.state().conversationWorktrees?.map(({ status }) => status)).toEqual([
        'cancelled',
        'creating',
      ]);
    } finally {
      cancelReceipt.resolve(cancelledPhase);
      await host.close();
    }
  });
}

test('bound retry submits while the failed attempt is still cleaning and preserves the independent draft', async () => {
  const f = fixture();
  const host = f.open();
  try {
    host.send(request());
    await host.refresh();
    const first = f.attempts.get('first-input')!;
    expect(host.blocksSend('another-session')).toBe(false);
    f.attempts.set('first-input', { ...first, phase: 'creating', revision: '8' });
    await host.refresh();
    expect(host.blocksSend('another-session')).toBe(false);
    expect(host.blocksSend('session')).toBe(true);
    expect(host.busy).toBe(true);
    f.attempts.set('first-input', {
      ...first,
      phase: 'cleaning',
      revision: '9',
      code: 'git_permission_denied',
    });
    await host.refresh();
    expect(host.blocksSend('session')).toBe(false);
    expect(host.state().worktreePreparation?.result).toMatchObject({
      phase: 'failed',
      worktree: { status: 'failed' },
    });

    f.drafts.set('session', { revision: 3, content: 'retry text' });
    f.drafts.set('new-conversation', { revision: 3, content: 'another conversation' });
    const retry = request('retry-input');
    retry.intent = { ...retry.intent, content: 'retry text' };
    const bound = { ...retry, attachmentSessionId: 'session', preparationRevision: 3 };
    expect(() => host.send({ ...bound, preparationRevision: 2 })).toThrow(
      'draft_revision_conflict',
    );
    expect(() =>
      host.send({ ...bound, creation: { ...bound.creation, commandId: 'other-creation' } }),
    ).toThrow('conversation_original_unresolved');
    host.send(bound);
    await host.refresh();
    const submitted = f.attempts.get('retry-input')!;
    expect(host.blocksSend('session')).toBe(true);
    expect(f.saved.get('first-input')?.settled).toBeUndefined();
    f.attempts.set('retry-input', { ...submitted, phase: 'accepted', revision: '9' });
    await host.refresh();
    expect(f.attempts.get('first-input')?.phase).toBe('cleaning');
    const retryStatus = () =>
      host.state().conversationWorktrees?.find(({ commandId }) => commandId === 'retry-input')
        ?.status;
    expect(retryStatus()).toBe('created');
    f.attempts.set('first-input', {
      ...f.attempts.get('first-input')!,
      phase: 'failed',
      revision: '10',
    });
    await host.refresh();
    expect(f.saved.get('first-input')?.settled).toBe(true);
    expect(retryStatus()).toBe('created');
    expect(f.reservedContents).toEqual(['draft', 'retry text']);
    expect(f.drafts.get('new-conversation')).toEqual({
      revision: 3,
      content: 'another conversation',
    });
    expect(f.consumedPreparations).toEqual(['first-input']);
  } finally {
    await host.close();
  }
});

test('a definitive failure while preparing a reserved worktree is reported as a failure', async () => {
  const f = fixture();
  const host = f.open(async () => {
    throw new ClientError('invalid_request', undefined, 400);
  });
  try {
    host.send({ ...request(), attachmentRevision: 1, imageIds: ['original-image'] });
    await host.refresh();
    await host.refresh();
    await host.refresh();
    expect(f.preparationFailures).toEqual([
      { commandId: 'first-input', reason: 'invalid_request' },
    ]);
    expect(f.submitted).toEqual([]);
    expect(host.state().worktreePreparation).toMatchObject({
      result: {
        creation: { phase: 'created' },
        worktree: { status: 'failed' },
        code: 'invalid_request',
      },
      draft: { content: 'draft' },
    });
    expect(f.saved.get('first-input')).toMatchObject({ settled: true, terminal: 'failed' });
  } finally {
    await host.close();
  }

  const original = f.saved.get('first-input')!;
  f.saved.set('first-input', {
    ...original,
    frozenAttachmentItems: [
      { id: 'original-image', name: 'original.png', kind: 'image', state: 'ready' },
    ],
  });
  const reopened = f.open();
  try {
    await reopened.refresh();
    expect(reopened.state().conversationWorktrees?.[0]).toMatchObject({
      commandId: 'first-input',
      status: 'failed',
    });
    expect(reopened.state().conversationWorktrees?.[0]?.failedImages).toEqual([
      { name: 'original.png' },
    ]);
    expect(f.submitted).toEqual([]);
  } finally {
    await reopened.close();
  }
});

test('an explicit stop while preparing a worktree takes precedence over a late local failure', async () => {
  const f = fixture();
  const started = Promise.withResolvers<void>();
  const fail = Promise.withResolvers<StartCommandRequest>();
  const host = f.open(async () => {
    started.resolve();
    return fail.promise;
  });
  try {
    host.send(request());
    await started.promise;
    host.cancel('first-input');
    fail.reject(new ClientError('input_file_invalid', undefined, 400));
    await host.refresh();
    await host.refresh();
    expect(f.preparationFailures).toEqual([]);
    expect(f.submitted).toEqual([]);
    expect(f.attempts.get('first-input')).toMatchObject({ phase: 'cancelled' });
    expect(f.saved.get('first-input')).toMatchObject({ settled: true, terminal: 'cancelled' });
  } finally {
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
    expect(host.state().worktreePreparation?.result.worktree?.status).toBe('failed');
    expect(host.blocksSend('session')).toBe(false);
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
    expect(reopened.state().worktreePreparation?.result.creation).toMatchObject({
      phase: 'created',
      input: { sessionId: row.sessionId, firstInputCommandId: row.commandId },
    });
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
    expect(host.cancel('first-input', true).worktree?.status).toBe('created');
    await host.refresh();
    expect(f.stoppedAfterHandoff).toEqual([]);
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

test('a cold Main checks the same continuation after its accepted response is lost', async () => {
  const f = fixture();
  f.loseContinuation();
  const before = f.open();
  let continuationCommandId: string;
  try {
    before.send(request());
    await before.refresh();
    const announced = before.cancel('first-input', true);
    continuationCommandId = announced.worktree!.continuation!.commandId;
    expect(before.cancel('first-input', true)).toEqual(announced);
    expect(before.blocksSend('session')).toBe(true);
    await before.refresh();
    expect(f.continuations).toMatchObject([
      { commandId: 'first-input', continuationCommandId, request: { content: 'draft' } },
    ]);
    expect(f.prepared).toEqual(['first-input', continuationCommandId]);
  } finally {
    await before.close();
  }
  const reopened = f.open();
  try {
    await reopened.refresh();
    expect(reopened.lookup('first-input')).toMatchObject({
      phase: 'accepted',
      worktree: {
        status: 'cancelled',
        continuation: { commandId: continuationCommandId, switched: true },
      },
      input: {
        sessionId: 'session',
        intent: { commandId: continuationCommandId },
        phase: 'applied',
      },
    });
    expect(reopened.blocksSend('session')).toBe(false);
    expect(f.continuations).toHaveLength(1);
  } finally {
    await reopened.close();
  }
});

test('continuing after failure admits the current draft in the same session without submitting Git', async () => {
  const f = fixture();
  const host = f.open();
  try {
    host.send(request());
    await host.refresh();
    const old = f.attempts.get('first-input')!;
    f.attempts.set(old.commandId, {
      ...old,
      phase: 'cleaning',
      code: 'invalid_base_ref',
      revision: '9',
    });
    await host.refresh();
    const edited = { content: 'Edited input for the project', revision: 3 };
    f.drafts.set(old.sessionId, edited);
    const next = request('project-input');
    const send = {
      ...next,
      intent: { ...next.intent, content: edited.content },
      preparationRevision: edited.revision,
      attachmentSessionId: old.sessionId,
      worktree: {},
      continueFromWorktreeFailure: old.commandId,
    };
    expect(() => host.send({ ...send, continueFromWorktreeFailure: 'stale' })).toThrow(
      'conversation_original_unresolved',
    );
    const accepted = host.send(send);
    expect(accepted.worktree).toMatchObject({ status: 'cancelling' });
    expect(host.send(send)).toEqual(accepted);
    await host.refresh();
    expect(f.reservedContents).toEqual(['draft', edited.content]);
    expect(f.submitted).toEqual([old.commandId]);
    expect(f.continuations).toMatchObject([
      { commandId: next.intent.commandId, request: { content: edited.content } },
    ]);
    expect(f.attempts.get(next.intent.commandId)).toMatchObject({
      sessionId: old.sessionId,
      creationCommandId: old.creationCommandId,
    });
    expect(host.lookup(old.commandId)).toMatchObject({
      phase: 'failed',
      code: 'invalid_base_ref',
    });
    expect(host.lookup(next.intent.commandId)).toMatchObject({
      phase: 'accepted',
      worktree: { continuation: { switched: true } },
    });
  } finally {
    await host.close();
  }
});
