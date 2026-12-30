import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type AgentClient,
  ClientError,
  type Command,
  canonicalCallerCommandRequest,
  type Message,
  type PermissionMutation,
} from '@kite-ai/client';
import { callerTextDigest, NativeCallerJournal } from '../electron/caller-journal';
import { NativeCaller } from '../electron/native-caller';
import { decodeNativeRequest } from '../electron/native-ipc';
import type { NativeWorktreeStart } from '../electron/private-data';
import { composeBrowserDraft, referenceSpan } from '../src/browser-annotation-content';
import type { NativeConversationResult, NativeDraft, NativeRequest } from '../src/native-bridge';
import { sharedProjectlessWorkspaceId } from '../src/native-projectless';
import {
  desktopTranscript,
  NativePlainHistory,
  NativeTranscriptProjection,
} from '../src/native-transcript';
import type { NativeRunFact } from '../src/tool-messages-bridge';
import { registerFirstRunTests } from './native-conversation/first-run.cases';
import { memoryPrivateData } from './private-data.fixture';
import { getSelectionPermissions } from './selection-permissions.fixture';

const text = 'first input\n雪🙂\u0000end';
test('formal Native transcript preserves the explicit final-only copy contract for the exact completed Run', () => {
  const message = (
    id: string,
    seq: string,
    content: string,
    extra: Partial<Message> = {},
  ): Message => ({
    id,
    seq,
    content,
    sessionId: 'session',
    runId: 'run',
    role: 'assistant',
    status: 'complete',
    ...extra,
  });
  const first = '先说明原方案🙂';
  const final = '最后给出完整结论 中文';
  const projection = desktopTranscript({
    storeId: 'current-store',
    sessionId: 'session',
    tools: [],
    runs: [
      {
        id: 'run',
        sessionId: 'session',
        originStoreId: 'restored-store',
        status: 'completed',
        isActive: false,
        createdAt: 1,
        finishedAt: 2,
        reason: null,
      },
    ],
    messages: [
      message('first', '2', first, {
        toolCalls: [{ id: 'tool', name: 'shell', arguments: 'excluded arguments' }],
      }),
      message('user', '1', 'excluded user', { role: 'user' }),
      message('tool', '3', 'excluded tool', { role: 'tool' }),
      message('final', '4', final),
    ],
  });
  expect(projection.messages.find((entry) => entry.id === 'first')?.finalReply).not.toBe(true);
  expect(projection.messages.find((entry) => entry.id === 'final')?.finalReply).toBe(true);
  expect(projection.messages.find((entry) => entry.id === 'final')?.copyText).toBe(final);
});

test('Native preserves the verified summary Turn while its result notice is still unread', () => {
  const report: NativeRunFact = {
    id: 'report-run',
    sessionId: 'session',
    originStoreId: 'store',
    agentContinuationOf: 'dispatch-run',
    conversationTurnId: 'user-run',
    status: 'running',
    isActive: true,
    createdAt: 3,
    finishedAt: null,
    reason: null,
  };
  const finished = { ...report, status: 'completed', isActive: false, finishedAt: 5 } as const;
  const reply: Message = {
    id: 'reply',
    role: 'assistant',
    seq: '2',
    sessionId: 'session',
    runId: report.id,
    status: 'complete',
    content: 'The rollback evidence is ready.',
  };
  const runTurn = (runId: string) => JSON.stringify(['native-run', 'store', 'session', runId]);
  const project = (run: NativeRunFact, historyLoading: boolean, messages = [reply]) =>
    desktopTranscript({
      storeId: 'store',
      sessionId: 'session',
      tools: [],
      runs: [run],
      messages,
      historyLoading,
      traceTurns: true,
    });
  const ownership = {
    turnId: runTurn(report.id),
    turnContinuationOf: runTurn('dispatch-run'),
    conversationTurnId: 'user-run',
    agentReportContinuation: true,
    systemKind: 'turn_timing',
    text: '',
  };
  for (const [run, historyLoading] of [
    [report, false],
    [finished, true],
  ] as const) {
    const { messages } = project(run, historyLoading);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ ...ownership, settled: !run.isActive });
  }
  for (const unverified of [
    { ...report, conversationTurnId: undefined },
    { ...report, conversationTurnId: report.id },
    { ...report, agentContinuationOf: report.id },
    { ...finished, originStoreId: 'restored-store' },
    { ...finished, sessionId: 'another-session' },
  ])
    expect(
      project(unverified, true).messages.some(
        (row) =>
          row.systemKind === 'turn_timing' && row.agentReportContinuation && row.conversationTurnId,
      ),
    ).toBe(false);

  const receipt: Message = {
    ...reply,
    id: 'receipt',
    role: 'system',
    seq: '1',
    sourceIds: ['receipt'],
    agentResult: {
      sourceId: 'receipt',
      executionId: 'carrier',
      resultRevision: '1',
      childSessionId: 'child-session',
      childRunId: 'child-run',
      name: 'Rollback evidence',
      contentComplete: true,
      outcome: 'succeeded',
      parentRunId: 'dispatch-run',
      conversationTurnId: 'user-run',
    },
  };
  const delivered = project(finished, true, [receipt, reply]).messages;
  expect(delivered[0]).toMatchObject({ id: 'receipt', agentResultOpening: true });
  expect(delivered[1]).toMatchObject({ id: 'reply', finalReply: true, copyText: reply.content });
});

test('Native reuses verified historical transcript rows for unchanged facts and plaintext streaming', () => {
  const input = {
    sessionId: 'session',
    storeId: 'store',
    traceTurns: true,
    tools: [],
    runs: [],
  };
  const history: Message = {
    id: 'history',
    sessionId: 'session',
    runId: null,
    seq: '1',
    role: 'user',
    status: 'complete',
    content: 'Original input',
  };
  const reply: Message = {
    ...history,
    id: 'reply',
    seq: '2',
    role: 'assistant',
    status: 'incomplete',
    content: 'stream',
  };
  const owner = {};
  const projection = new NativeTranscriptProjection();
  const project = (messages: Message[], boundary = 'view', bodyRevision = 0) => {
    const result = projection.project(owner, boundary, bodyRevision, { ...input, messages });
    expect(result).toEqual(desktopTranscript({ ...input, messages }));
    return result;
  };
  const start = project([history, reply]);
  const appended = { ...reply, content: 'stream continues' };
  const prose = new NativePlainHistory();
  const prefix = prose.read([history, reply]);
  expect(prefix).toBeDefined();
  expect(prose.read([history, appended])).toBe(prefix);
  const live = project([history, appended]);
  expect(live.messages[0]).toBe(start.messages[0]);
  expect(live.messages[1]).not.toBe(start.messages[1]);
  expect(live.messages[1]?.text).toBe(appended.content);
  const revised = { ...history, content: 'Restored input' };
  expect(prose.read([revised, appended])).not.toBe(prefix);
  expect(prose.read([revised, { ...appended, role: 'tool' }])).toBeUndefined();
  const corrected = project([revised, appended]);
  expect(corrected.messages[0]).not.toBe(live.messages[0]);
  const switched = project([revised, appended], 'reconnected');
  expect(switched.messages[0]).not.toBe(corrected.messages[0]);
  const verified = project([revised, appended], 'reconnected', 1);
  expect(verified.messages[0]).not.toBe(switched.messages[0]);
  const saved = { ...appended, status: 'complete' as const };
  const complete = project([revised, saved], 'reconnected', 1);
  expect(complete.messages[1]?.settled).toBe(true);
  expect(project([revised, saved], 'reconnected', 1)).toBe(complete);
  const newSource = { ...saved, sourceIds: ['new-model-source'] };
  const replaced = project([revised, newSource], 'reconnected', 1);
  expect(replaced.messages[0]).not.toBe(complete.messages[0]);
  expect(project([revised, newSource], 'reconnected', 2)).not.toBe(replaced);
});
function fixture(
  protectMissingUserDirectory = false,
  savedText = text,
  cleaningWorktree = false,
  projectless = false,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'native-conversation-')));
  const data = memoryPrivateData(),
    drafts = new Map<string, NativeDraft>();
  const id = (scope: unknown) => createHash('sha256').update(JSON.stringify(scope)).digest('hex');
  data.read = (scope) =>
    drafts.get(id(scope)) ?? { id: id(scope), ...scope, content: '', revision: 0 };
  data.save = (scope, revision, content, _notes, _offset, _files, references) => {
    const old = data.read(scope);
    if (old.revision !== revision) throw Error('draft_revision_conflict');
    if (old.references?.length && references === undefined)
      throw Error('content_references_required');
    const draft = {
      ...old,
      content,
      revision: revision + 1,
      ...(references ? { references } : {}),
    };
    drafts.set(draft.id, draft);
    return draft;
  };
  data.readId = (key) => {
    const draft = drafts.get(key);
    if (!draft) throw Error('draft_not_found');
    return draft;
  };
  let creates = 0,
    starts = 0,
    modes = 0,
    trusts = 0,
    gets = 0,
    mode = 'auto',
    trusted = true;
  let loseCreation = false,
    loseInput = false,
    loseMode = false,
    rejectMode = false,
    loseTrust = false;
  let active = false;
  let releaseCreate: (() => void) | undefined;
  const commands = new Map<string, Command>(),
    mutations = new Map<string, PermissionMutation>();
  const workspaces = [{ id: 'w', name: 'Workspace', rootUri: pathToFileURL(root).href }];
  const registeredSessions = new Map<string, string>();
  const session = (sessionId: string) => ({
    id: sessionId,
    workspaceId: registeredSessions.get(sessionId) ?? 'w',
    rootSessionId: sessionId,
    parentSessionId: null,
    title: sessionId,
    nextSeq: '0',
    deletedAt: null,
    controlRevision: '0',
    contextSelectionId: 'context',
  });
  const port = {
    serverInfo: {
      storeId: 'store',
      subjectId: 'user',
      capabilities: ['configuration_management', 'permission_controls'],
    },
    getSelectionPermissions,
    connect: async () => ({}),
    async observe({ signal }: { signal: AbortSignal }) {
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
    },
    disposeNetwork() {},
    getView: async (sessionId: string) => ({
      storeId: 'store',
      snapshotCursor: '0',
      session: session(sessionId),
      runs: sessionId === 'busy' && active ? [{ isActive: true }] : [],
      executions: [],
      messages: [],
    }),
    listAllSessions: async () => [
      ...[...registeredSessions.keys()].map(session),
      ...(active ? [session('busy')] : []),
    ],
    listAllWorkspaces: async () => [...workspaces],
    async createWorkspace(input: (typeof workspaces)[number]) {
      const { id, name, rootUri } = input;
      const workspace = { id, name, rootUri };
      workspaces.push(workspace);
      return workspace;
    },
    getModelSettings: async (
      scope: string,
      options: { workspaceId?: string; checkModelCredential?: 'true'; credentialModelId?: string },
    ) => ({
      storeId: 'store',
      scope,
      workspaceId: options.workspaceId,
      readSet: null,
      errors: [],

      ...(options.checkModelCredential
        ? {
            credentialReadiness: {
              modelId: options.credentialModelId ?? 'model',
              status: 'not_required' as const,
            },
          }
        : {}),
      models: [
        {
          id: 'model',
          enabled: true,
          configured: true,
          diagnostics: [],
          reasoningEffortChoices: ['low', 'high'],
        },
      ],
    }),
    getPermissionMode: async (sessionId: string) => ({
      storeId: 'store',
      sessionId,
      scopeSessionId: sessionId,
      mode,
      revision: String(modes),
      defaultMode: 'auto',
      defaultRevision: '0',
    }),
    getWorkspaceTrust: async () => ({
      storeId: 'store',
      workspaceId: 'w',
      trusted,
      status: trusted ? 'trusted' : 'untrusted',
      revision: String(trusts),
      canonicalIdentity: 'a'.repeat(64),
      externalReadScopeDigest: 'b'.repeat(64),
      readScopes: [
        { kind: 'workspace', description: 'workspace' },
        { kind: 'profile_skills', description: 'profile skills' },
      ],
    }),
    async setWorkspaceTrust(_workspace: string, input: { commandId: string }) {
      trusts++;
      trusted = true;
      const result = {
        commandId: input.commandId,
        kind: 'workspace.trust',
        state: 'applied',
        receipt: { status: 'applied' },
      } as PermissionMutation;
      mutations.set(input.commandId, result);
      if (loseTrust) throw new ClientError('network_outcome_unknown');
      return result;
    },
    async setPermissionMode(_session: string, input: { commandId: string; mode: string }) {
      modes++;
      if (rejectMode) throw new ClientError('permission_revision_conflict', undefined, 409);
      mode = input.mode;
      const result = {
        commandId: input.commandId,
        kind: 'permission.mode',
        state: 'applied',
        receipt: { status: 'applied' },
      } as PermissionMutation;
      mutations.set(input.commandId, result);
      if (loseMode) throw new ClientError('network_outcome_unknown');
      return result;
    },
    getPermissionMutation: async (commandId: string) => {
      gets++;
      return mutations.get(commandId)!;
    },
    async createSession(input: { commandId: string; sessionId: string; workspaceId: string }) {
      creates++;
      if (projectless) registeredSessions.set(input.sessionId, input.workspaceId);
      expect(
        data.read({
          storeId: 'store',
          workspaceId: input.workspaceId,
          rootSessionId: input.sessionId,
        }).content,
      ).toBe(savedText);
      commands.set(input.commandId, {
        id: input.commandId,
        sessionId: input.sessionId,
        originStoreId: 'store',
        kind: 'session.create',
        cancelRequestedAt: null,
        status: 'applied',
        receipt: { sessionId: input.sessionId },
      } as Command);
      if (releaseCreate)
        await new Promise<void>((resolve) => {
          releaseCreate = resolve;
        });
      if (loseCreation) throw new ClientError('network_outcome_unknown');
      return session(input.sessionId);
    },
    async startRun(
      sessionId: string,
      input: Extract<NativeRequest, { method: 'conversation.send' }>['intent'],
    ) {
      starts++;
      expect(
        data.callers().find((row) => row.intent.request.commandId === input.commandId)?.intent
          .request,
      ).toEqual(input);
      const result = {
        id: input.commandId,
        sessionId,
        originStoreId: 'store',
        subjectId: 'user',
        kind: 'run.start',
        status: 'accepted',
        receipt: null,
        requestDigest: callerTextDigest(canonicalCallerCommandRequest(input)),
      } as Command;
      commands.set(input.commandId, result);
      if (loseInput) throw new ClientError('network_outcome_unknown');
      return result;
    },
    getCommand: async (commandId: string) => {
      gets++;
      const command = commands.get(commandId);
      if (!command) throw new ClientError('command_not_found', undefined, 404);
      return command;
    },
  } as unknown as AgentClient;
  const request: Extract<NativeRequest, { method: 'conversation.send' }> = {
    method: 'conversation.send',
    generation: 1,
    creation: {
      expectedStoreId: 'store',
      workspaceId: 'w',
      sessionId: 'new-session',
      commandId: 'new-creation',
      title: 'New',
    },
    intent: {
      kind: 'run.start',
      expectedStoreId: 'store',
      commandId: 'first-input',
      content: text,
      modelId: 'model',
      reasoningEffort: 'high',
    },
    permissionMode: 'accept_edits',
  };
  const oldCreation = { ...request.creation, commandId: 'old-creation', sessionId: 'old-session' };
  const oldCommandId = 'old-input';
  if (cleaningWorktree) {
    let original: NativeWorktreeStart = {
      request: {
        ...request,
        creation: oldCreation,
        intent: { ...request.intent, commandId: oldCommandId },
        worktree: {},
      },
      draft: data.save(
        { storeId: 'store', workspaceId: 'w', rootSessionId: oldCreation.sessionId },
        0,
        savedText,
      ),
    };
    data.worktreeStarts = () => [original];
    data.saveWorktreeStart = (value) => {
      original = value;
      return original;
    };
  }
  const createCaller = () =>
    new NativeCaller(
      port,
      () => {},
      data,
      protectMissingUserDirectory ? [join(root, '.kite-code')] : [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      projectless || cleaningWorktree,
      undefined,
      undefined,
      undefined,
      undefined,
      cleaningWorktree
        ? async (input) => {
            expect(input.operation).toBe('lookup');
            return {
              attempts: [
                {
                  storeId: 'store',
                  workspaceId: 'w',
                  sessionId: oldCreation.sessionId,
                  creationCommandId: oldCreation.commandId,
                  commandId: oldCommandId,
                  phase: 'cleaning',
                  revision: '2',
                },
              ],
            };
          }
        : undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      projectless ? join(root, 'projectless') : undefined,
    );
  const caller = createCaller();
  return {
    caller,
    createCaller,
    root,
    data,
    request,
    port,
    counts: () => ({ creates, starts, modes, trusts, gets }),
    effectiveMode: () => mode,
    loseCreate: () => {
      loseCreation = true;
    },
    loseStart: () => {
      loseInput = true;
    },
    losePermission: () => {
      loseMode = true;
    },
    loseTrust: () => {
      loseTrust = true;
    },
    failPermission: (value: boolean) => {
      rejectMode = value;
    },
    untrust: () => {
      trusted = false;
    },
    active: (value: boolean) => {
      active = value;
    },
    holdCreate: () => {
      releaseCreate = () => {};
    },
    releaseCreate: () => releaseCreate?.(),
    async ready() {
      await caller.invoke({ method: 'attach' });
      await caller.invoke({ method: 'directory', generation: 1 });
    },
    async close() {
      await caller.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('first send checks local credential readiness before starting a conversation', async () => {
  const f = fixture();
  try {
    await f.ready();
    const original = f.port.getModelSettings.bind(f.port);
    let report = false;
    f.port.getModelSettings = async (scope, query) => {
      const view = await original(scope, query);
      expect(query).toMatchObject({
        storeId: 'store',
        checkModelCredential: 'true',
        credentialModelId: 'model',
      });
      return {
        ...view,
        credentialReadiness: report ? { modelId: 'model', status: 'unavailable' } : undefined,
      };
    };
    expect(await f.caller.invoke(f.request)).toMatchObject({
      phase: 'failed',
      stage: 'create',
      code: 'model_credential_readiness_unavailable',
    });
    expect(f.counts()).toMatchObject({ creates: 0, starts: 0 });
    report = true;
    expect(
      await f.caller.invoke({
        ...f.request,
        intent: { ...f.request.intent, commandId: 'missing-key' },
      }),
    ).toMatchObject({
      phase: 'failed',
      stage: 'create',
      code: 'credential_unavailable',
    });
    expect(f.counts()).toMatchObject({ creates: 0, starts: 0 });
  } finally {
    await f.close();
  }
});

test('first send rejects a stale conversation effort excluded in this provider’s settings before creating a session', async () => {
  const f = fixture();
  try {
    await f.ready();
    const original = f.port.getModelSettings.bind(f.port);
    f.port.getModelSettings = async (...args) => {
      const view = await original(...args);
      const connectionId = 'a'.repeat(64);
      view.models[0]!.connectionId = connectionId;
      view.providerEfforts = [{ connectionId, choices: ['low'] }];
      return view;
    };
    expect(await f.caller.invoke(f.request)).toMatchObject({
      phase: 'failed',
      code: 'model_reasoning_effort_unsupported',
    });
    expect(f.counts()).toMatchObject({ creates: 0, starts: 0 });
    expect(
      await f.caller.invoke({
        ...f.request,
        intent: { ...f.request.intent, commandId: 'revised-effort', reasoningEffort: 'low' },
      }),
    ).toMatchObject({ phase: 'accepted' });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1 });
  } finally {
    await f.close();
  }
});

test('an ordinary first send starts independently of a previously observed worktree cleanup', async () => {
  const f = fixture(false, text, true);
  try {
    await f.ready();
    const state = await f.caller.invoke({ method: 'state', generation: 1 });
    expect(
      state && 'conversationWorktrees' in state && state.conversationWorktrees?.[0]?.status,
    ).toBe('cancelled');
    const sent = (await f.caller.invoke(f.request)) as NativeConversationResult;
    expect(sent.phase).toBe('accepted');
    expect(sent.input?.sessionId).toBe(f.request.creation.sessionId);
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1 });
    const after = await f.caller.invoke({ method: 'state', generation: 1 });
    expect(
      after && 'conversationWorktrees' in after && after.conversationWorktrees?.[0]?.status,
    ).toBe('cancelled');
    await f.caller.invoke({
      method: 'select',
      generation: 1,
      sessionId: f.request.creation.sessionId,
    });
    const selection = f.caller.state().selection;
    expect(selection?.session.id).toBe(f.request.creation.sessionId);
    expect(selection?.workspaceChangePairSupported).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('fresh Full conversation applies its exact mode before the first Run and never relies on the default display', async () => {
  const f = fixture();
  try {
    await f.ready();
    expect(f.effectiveMode()).toBe('auto');
    const startRun = f.port.startRun.bind(f.port);
    f.port.startRun = async (sessionId, input) => {
      expect(sessionId).toBe('new-session');
      expect(f.effectiveMode()).toBe('full');
      return startRun(sessionId, input);
    };
    const request = { ...f.request, permissionMode: 'full' as const };
    const result = await f.caller.invoke(request);
    expect(result).toMatchObject({ phase: 'accepted', stage: 'input' });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1, modes: 1 });
    const mode = f.caller
      .state()
      .permissionSubmissions.find((entry) => entry.kind === 'permission.mode');
    expect(mode).toMatchObject({
      sessionId: 'new-session',
      phase: 'applied',
      intent: { mode: 'full', makeDefault: false },
    });
    expect(await f.caller.invoke(request)).toEqual(result);
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1, modes: 1 });
  } finally {
    await f.close();
  }
});

registerFirstRunTests(fixture);

test('first send saves original text, reuses creation/permission/input callers and never changes the reading selection', async () => {
  const f = fixture();
  const reads: string[] = [];
  const getView = f.port.getView.bind(f.port);
  const startRun = f.port.startRun.bind(f.port);
  f.port.serverInfo!.capabilities.push('session_state', 'session_reconciliation');
  f.port.getSessionState = async (id, options) => {
    if (id === 'new-session') reads.push('state');
    return getView(id, options);
  };
  f.port.getView = async (id, options) => {
    if (id === 'new-session') reads.push('view');
    return getView(id, options);
  };
  f.port.reconcileSessionState = async (id, options) => {
    if (id === 'new-session') reads.push('reconcile');
    return getView(id, options);
  };
  f.port.startRun = async (id, input, options) => {
    if (id === 'new-session') reads.push('start');
    return startRun(id, input, options);
  };
  try {
    await f.ready();
    f.untrust();
    f.holdCreate();
    await f.caller.invoke({ method: 'select', generation: 1, sessionId: 'original' });
    const sending = f.caller.invoke(f.request);
    while (f.counts().creates === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    await f.caller.invoke({ method: 'select', generation: 1, sessionId: 'later' });
    f.releaseCreate();
    const result = await sending;
    expect(reads.slice(0, reads.indexOf('start') + 1)).toEqual(['state', 'state', 'start']);
    expect(result).toMatchObject({
      kind: 'conversation',
      phase: 'accepted',
      stage: 'input',
      creation: { phase: 'created' },
      input: { sessionId: 'new-session', intent: { commandId: 'first-input' } },
    });
    expect(f.caller.state().selection?.session.id).toBe('later');
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1, modes: 1, trusts: 1 });
    expect(f.data.callers()[0]?.intent.draft).toMatchObject({
      revision: '1',
      textDigest: callerTextDigest(text),
    });
    expect(f.data.modelRoute('store', 'new-session')).toBe('model');
    expect(await f.caller.invoke(f.request)).toEqual(result);
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1, modes: 1, trusts: 1 });
  } finally {
    await f.close();
  }
});

test.each([
  'permission',
  'creation',
  'input',
] as const)('first-send %s failure retains exact draft line endings through a fresh Main caller without replay', async (stage) => {
  const draftLineEndings = '\r\n\n\r\n',
    raw = text + draftLineEndings,
    f = fixture(false, raw);
  let cold: NativeCaller | undefined;
  try {
    await f.ready();
    if (stage === 'permission') f.failPermission(true);
    else if (stage === 'creation') f.loseCreate();
    else f.loseStart();
    const request = { ...f.request, draftLineEndings };
    expect(decodeNativeRequest(request)).toEqual(request);
    const result = await f.caller.invoke(request);
    expect(result).toMatchObject({
      phase: stage === 'permission' ? 'failed' : 'unknown',
      stage: stage === 'creation' ? 'create' : stage,
    });
    const counts = f.counts();
    expect(await f.caller.invoke(request)).toEqual(result);
    expect(f.counts()).toEqual(counts);
    await expect(f.caller.invoke({ ...request, draftLineEndings: '\n' })).rejects.toMatchObject({
      code: 'caller_intent_conflict',
    });
    if (stage === 'input')
      expect(f.data.callers()[0]?.intent).toMatchObject({
        request: f.request.intent,
        draft: { revision: '1', textDigest: callerTextDigest(raw) },
      });
    await f.caller.close();
    cold = new NativeCaller(f.port, () => {}, f.data);
    await cold.invoke({ method: 'attach' });
    await cold.invoke({ method: 'directory', generation: 1 });
    await cold.invoke({ method: 'select', generation: 1, sessionId: 'new-session' });
    expect(
      await cold.invoke({ method: 'draft.read', generation: 1, sessionId: 'new-session' }),
    ).toMatchObject({ content: raw, revision: 1 });
    expect(f.counts()).toEqual(counts);
  } finally {
    await cold?.close();
    await f.close();
  }
});

test.each([
  text,
  '',
])('first-send accepted input keeps normalized immutable content and a raw draft proof: %j', async (content) => {
  const draftLineEndings = '\r\n\n\r',
    raw = content + draftLineEndings,
    f = fixture(false, raw);
  try {
    await f.ready();
    const request = {
      ...f.request,
      intent: {
        ...f.request.intent,
        content,
        ...(content ? {} : { files: [{ name: 'owned.txt', uri: 'file:///owned.txt' }] }),
      },
      draftLineEndings,
    };
    expect(decodeNativeRequest(request)).toEqual(request);
    expect(await f.caller.invoke(request)).toMatchObject({ phase: 'accepted' });
    expect(f.data.callers()[0]?.intent).toMatchObject({
      request: request.intent,
      draft: { revision: '1', textDigest: callerTextDigest(raw) },
    });
    expect(f.data.callers()[0]?.intent.request).toEqual(request.intent);
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1 });
  } finally {
    await f.close();
  }
});

test('first-send private draft suffix rejects changed content and excess bytes without duplicating a long prompt', async () => {
  const f = fixture();
  try {
    await f.ready();
    for (const draftLineEndings of ['not line endings', '\n ', null, 1]) {
      const request = { ...f.request, draftLineEndings } as unknown as NativeRequest;
      expect(() => decodeNativeRequest(request)).toThrow('invalid_native_request');
      await expect(f.caller.invoke(request)).rejects.toMatchObject({
        code: 'invalid_native_request',
      });
    }
    const untrimmed = {
      ...f.request,
      intent: { ...f.request.intent, content: `${text}\n` },
      draftLineEndings: '\n',
    };
    expect(() => decodeNativeRequest(untrimmed)).toThrow('invalid_native_request');
    await expect(f.caller.invoke(untrimmed)).rejects.toMatchObject({
      code: 'invalid_native_request',
    });
    const oversized = { ...f.request, draftLineEndings: '\n'.repeat(1048576) };
    expect(() => decodeNativeRequest(oversized)).toThrow('native_request_too_large');
    await expect(f.caller.invoke(oversized)).rejects.toMatchObject({
      code: 'invalid_native_request',
    });
    const long = {
      ...f.request,
      intent: { ...f.request.intent, content: '雪'.repeat(200000) },
      draftLineEndings: '\r\n',
    };
    expect(decodeNativeRequest(long)).toEqual(long);
    expect(f.counts()).toEqual({ creates: 0, starts: 0, modes: 0, trusts: 0, gets: 0 });
  } finally {
    await f.close();
  }
});

test('an existing project-bound Session prepares host read scope before submitting the original input without changing its mode', async () => {
  const f = fixture();
  try {
    await f.ready();
    f.untrust();
    await f.caller.invoke({ method: 'select', generation: 1, sessionId: 'existing' });
    expect(f.counts()).toMatchObject({ creates: 0, trusts: 0, starts: 0, modes: 0 });
    expect(
      await f.caller.invoke({
        method: 'submit',
        generation: 1,
        sessionId: 'existing',
        intent: f.request.intent,
      }),
    ).toMatchObject({ phase: 'accepted', sessionId: 'existing' });
    expect(f.counts()).toMatchObject({ creates: 0, trusts: 1, starts: 1, modes: 0 });
    expect(f.caller.state().selection?.permissions?.trust.trusted).toBe(true);
    expect(f.data.callers()[0]!.intent.request).toEqual(f.request.intent);
    expect(f.caller.state().selection?.session.id).toBe('existing');
  } finally {
    await f.close();
  }
});

test('unknown background project preparation keeps its original permission query and never starts or replays input', async () => {
  const f = fixture();
  try {
    await f.ready();
    f.untrust();
    f.loseTrust();
    const result = (await f.caller.invoke(f.request)) as NativeConversationResult;
    expect(result).toMatchObject({ phase: 'unknown', stage: 'permission' });
    expect(result.permissionCommandId).toBeString();
    expect(f.counts()).toMatchObject({ creates: 1, trusts: 1, starts: 0, modes: 0 });
    expect(await f.caller.invoke(f.request)).toEqual(result);
    await f.caller.invoke({
      method: 'conversation.lookup',
      generation: 1,
      commandId: f.request.intent.commandId,
    });
    expect(f.counts()).toMatchObject({ creates: 1, trusts: 1, starts: 0, modes: 0 });
    expect(
      f.data.read({ storeId: 'store', workspaceId: 'w', rootSessionId: 'new-session' }).content,
    ).toBe(text);
  } finally {
    await f.close();
  }
});

test('unknown original creation/input is GET-only; cold creation cannot gain permission or start authority', async () => {
  const f = fixture();
  try {
    await f.ready();
    f.loseCreate();
    expect(await f.caller.invoke(f.request)).toMatchObject({
      phase: 'unknown',
      stage: 'create',
      creation: { phase: 'unknown' },
    });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 0, modes: 0 });
    expect(
      await f.caller.invoke({
        method: 'conversation.lookup',
        generation: 1,
        commandId: 'first-input',
      }),
    ).toMatchObject({
      phase: 'failed',
      code: 'conversation_continue_explicit',
      creation: { phase: 'created' },
    });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 0, modes: 0 });
    const cold = new NativeCaller(f.port, () => {}, f.data);
    try {
      await cold.invoke({ method: 'attach' });
      await cold.invoke({ method: 'directory', generation: 1 });
      expect(await cold.invoke(f.request)).toMatchObject({
        phase: 'unknown',
        code: 'conversation_original_saved',
      });
      expect(f.counts()).toMatchObject({ creates: 1, starts: 0, modes: 0 });
    } finally {
      await cold.close();
    }
    f.loseStart();
    const retry = { ...f.request, intent: { ...f.request.intent, commandId: 'explicit-input' } };
    expect(await f.caller.invoke(retry)).toMatchObject({ phase: 'unknown', stage: 'input' });
    expect(
      await f.caller.invoke({
        method: 'conversation.lookup',
        generation: 1,
        commandId: 'explicit-input',
      }),
    ).toMatchObject({ phase: 'accepted', input: { intent: { commandId: 'explicit-input' } } });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1, modes: 1 });
  } finally {
    await f.close();
  }
});

test.each([
  'accept_edits',
  'full',
] as const)('%s permission failure retains created Session and draft; unknown mode must be checked before explicit continuation', async (permissionMode) => {
  const f = fixture();
  f.request.permissionMode = permissionMode;
  try {
    await f.ready();
    f.failPermission(true);
    expect(await f.caller.invoke(f.request)).toMatchObject({
      phase: 'failed',
      stage: 'permission',
      creation: { phase: 'created' },
      code: 'permission_revision_conflict',
    });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 0, modes: 1 });
    f.failPermission(false);
    f.losePermission();
    const next = { ...f.request, intent: { ...f.request.intent, commandId: 'retry-mode' } };
    expect(await f.caller.invoke(next)).toMatchObject({
      phase: 'unknown',
      stage: 'permission',
      creation: { phase: 'created' },
    });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 0, modes: 2 });
    expect(await f.caller.invoke(next)).toMatchObject({ phase: 'unknown' });
    const result = (await f.caller.invoke({
      method: 'conversation.lookup',
      generation: 1,
      commandId: 'retry-mode',
    })) as NativeConversationResult;
    expect(result).toMatchObject({ phase: 'failed', code: 'conversation_continue_explicit' });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 0, modes: 2 });
    expect(
      await f.caller.invoke({
        ...f.request,
        intent: { ...f.request.intent, commandId: 'after-check' },
      }),
    ).toMatchObject({ phase: 'accepted' });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1, modes: 2 });
  } finally {
    await f.close();
  }
});

test('first configuration remains usable while its protected user directory has not been created', async () => {
  const f = fixture(true);
  try {
    await f.ready();
    expect(existsSync(join(f.root, '.kite-code'))).toBe(false);
    expect(
      await f.caller.invoke({ method: 'conversation.models.read', generation: 1 }),
    ).toMatchObject({ kind: 'settings.models', scope: 'user' });
    expect(f.counts()).toMatchObject({ creates: 0, starts: 0, modes: 0, trusts: 0 });
  } finally {
    await f.close();
  }
});

test('preparation only reads known canonical projects and user models; closed IPC rejects injected path and control identities', async () => {
  const f = fixture();
  try {
    await f.ready();
    expect(
      await f.caller.invoke({ method: 'conversation.branch', generation: 1, workspaceId: 'w' }),
    ).toMatchObject({ repository: false, workspaceId: 'w' });
    expect(
      await f.caller.invoke({ method: 'conversation.models.read', generation: 1 }),
    ).toMatchObject({ kind: 'settings.models', scope: 'user', canWrite: false });
    expect(f.counts()).toMatchObject({ creates: 0, starts: 0, modes: 0, trusts: 0 });
    await expect(
      f.caller.invoke({ method: 'conversation.branch', generation: 1, workspaceId: 'foreign' }),
    ).rejects.toMatchObject({ code: 'workspace_observation_unavailable' });
    expect(decodeNativeRequest(f.request)).toEqual(f.request);
    for (const request of [
      { ...f.request, path: '/etc' },
      { ...f.request, creation: { ...f.request.creation, rootUri: 'file:///etc' } },
      { ...f.request, intent: { ...f.request.intent, subjectId: 'foreign' } },
      { ...f.request, intent: { ...f.request.intent, kind: 'input.steer' } },
      { ...f.request, targetBranch: 'x'.repeat(1025) },
    ])
      expect(() => decodeNativeRequest(request)).toThrow('invalid_native_request');
  } finally {
    await f.close();
  }
});

test('initializing a repository names a branch without a usable first commit', async () => {
  const f = fixture();
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: f.root });
    await f.ready();
    expect(
      await f.caller.invoke({ method: 'conversation.branch', generation: 1, workspaceId: 'w' }),
    ).toMatchObject({ repository: true, hasHead: false, current: 'main', branches: [] });
    expect(f.counts()).toMatchObject({ creates: 0, starts: 0 });
  } finally {
    await f.close();
  }
});

test('local selection switches immediately after confirmation and legacy sends retain their guards', async () => {
  const f = fixture();
  const git = (...args: string[]) =>
    String(
      execFileSync(
        'git',
        ['-c', 'user.name=Native fixture', '-c', 'user.email=native@example.invalid', ...args],
        { cwd: f.root, encoding: 'utf8' },
      ),
    ).trim();
  try {
    git('init', '-b', 'main');
    writeFileSync(join(f.root, 'fixture.txt'), 'original\n');
    git('add', 'fixture.txt');
    git('commit', '-m', 'owned fixture');
    git('branch', 'dev');
    await f.ready();
    const request = {
      method: 'conversation.switchBranch' as const,
      generation: 1,
      expectedStoreId: 'store',
      workspaceId: 'w',
      target: 'dev',
    };
    expect(decodeNativeRequest(request)).toEqual(request);
    expect(() => decodeNativeRequest({ ...request, discardConfirmed: true })).toThrow();
    const select = (confirm: () => Promise<boolean>) =>
      f.caller.conversation.selectBranch(request, confirm, () => {});
    const file = join(f.root, 'fixture.txt');
    writeFileSync(file, 'staged');
    git('add', 'fixture.txt');
    writeFileSync(file, 'edited');
    const extra = join(f.root, 'new [1].txt');
    writeFileSync(extra, 'untracked');
    expect((await select(async () => false)).current).toBe('main');
    expect(readFileSync(file, 'utf8')).toBe('edited');
    const stale = await select(async () => {
      writeFileSync(file, 'later');
      return true;
    });
    expect(stale.current).toBe('main');
    expect(readFileSync(file, 'utf8')).toBe('later');
    const busy = await select(async () => {
      f.active(true);
      return true;
    });
    expect(busy.switchIssue).toBe('busy');
    f.active(false);
    expect((await select(async () => true)).current).toBe('dev');
    expect(git('branch', '--show-current')).toBe('dev');
    expect(readFileSync(file, 'utf8')).toBe('original\n');
    expect(existsSync(extra)).toBe(false);
    expect(git('status', '--porcelain')).toBe('');
    const clean = await f.caller.conversation.selectBranch(
      { ...request, target: 'main' },
      async () => false,
      () => {},
    );
    expect(clean.current).toBe('main');
    expect(
      await f.caller.invoke({ method: 'conversation.branch', generation: 1, workspaceId: 'w' }),
    ).toMatchObject({
      repository: true,
      hasHead: true,
      current: 'main',
      branches: ['dev', 'main'],
    });
    expect(git('branch', '--show-current')).toBe('main');
    expect(f.counts()).toMatchObject({ creates: 0, starts: 0 });
    f.active(true);
    expect(await f.caller.invoke({ ...f.request, targetBranch: 'dev' })).toMatchObject({
      phase: 'failed',
      code: 'git_active_work',
    });
    expect(git('branch', '--show-current')).toBe('main');
    f.active(false);
    writeFileSync(join(f.root, 'untracked.txt'), 'keep these bytes');
    expect(
      await f.caller.invoke({
        ...f.request,
        intent: { ...f.request.intent, commandId: 'dirty-input' },
        targetBranch: 'dev',
      }),
    ).toMatchObject({ phase: 'failed', code: 'git_workspace_dirty' });
    expect(git('branch', '--show-current')).toBe('main');
    expect(f.counts()).toMatchObject({ creates: 0, starts: 0 });
    rmSync(join(f.root, 'untracked.txt'));
    const protectedCaller = new NativeCaller(f.port, () => {}, f.data, [f.root]);
    try {
      await protectedCaller.invoke({ method: 'attach' });
      await protectedCaller.invoke({ method: 'directory', generation: 1 });
      expect(await protectedCaller.invoke({ ...f.request, targetBranch: 'dev' })).toMatchObject({
        phase: 'failed',
        code: 'git_protected_root',
      });
      expect(git('branch', '--show-current')).toBe('main');
      expect(f.counts()).toMatchObject({ creates: 0, starts: 0 });
    } finally {
      await protectedCaller.close();
    }
    const mainHead = git('rev-parse', 'HEAD');
    expect(
      await f.caller.invoke({
        ...f.request,
        intent: { ...f.request.intent, commandId: 'stale-model-input', modelId: 'missing-model' },
        targetBranch: 'dev',
      }),
    ).toMatchObject({ phase: 'failed', code: 'model_selection_unavailable' });
    expect(git('branch', '--show-current')).toBe('main');
    expect(git('rev-parse', 'HEAD')).toBe(mainHead);
    expect(
      await f.caller.invoke({
        ...f.request,
        intent: { ...f.request.intent, commandId: 'mismatched-draft-input' },
        targetBranch: 'dev',
        draftDocument: {
          content: 'unrelated draft',
          browserAnnotations: [],
          annotationImageOffset: 0,
        },
      }),
    ).toMatchObject({ phase: 'failed', code: 'draft_content_mismatch' });
    expect(git('branch', '--show-current')).toBe('main');
    expect(git('rev-parse', 'HEAD')).toBe(mainHead);
    expect(f.counts()).toMatchObject({ creates: 0, starts: 0 });
    const original = f.port.getModelSettings.bind(f.port);
    f.port.getModelSettings = (async (...args) => {
      expect(git('branch', '--show-current')).toBe('main');
      return await original(...args);
    }) as AgentClient['getModelSettings'];
    expect(
      await f.caller.invoke({
        ...f.request,
        intent: { ...f.request.intent, commandId: 'explicit-clean-input' },
        targetBranch: 'dev',
      }),
    ).toMatchObject({ phase: 'accepted' });
    expect(git('branch', '--show-current')).toBe('dev');
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1 });
  } finally {
    await f.close();
  }
});

test('a first accepted command can resolve to a pre-Run rejection and an explicit retry reuses only its created Session', async () => {
  const f = fixture();
  let reject = false;
  const get = f.port.getCommand.bind(f.port);
  f.port.getCommand = async (id, options) => {
    const command = await get(id, options);
    return reject && id === f.request.intent.commandId
      ? { ...command, status: 'rejected', receipt: { reason: 'shell_asset_unavailable' } }
      : command;
  };
  try {
    await f.ready();
    expect(await f.caller.invoke(f.request)).toMatchObject({ phase: 'accepted' });
    reject = true;
    expect(
      await f.caller.invoke({
        method: 'conversation.lookup',
        generation: 1,
        commandId: f.request.intent.commandId,
      }),
    ).toMatchObject({
      phase: 'failed',
      code: 'shell_asset_unavailable',
      input: { phase: 'rejected' },
    });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1 });
    const retry = { ...f.request, intent: { ...f.request.intent, commandId: 'explicit-retry' } };
    expect(await f.caller.invoke(retry)).toMatchObject({ phase: 'accepted' });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 2 });
  } finally {
    await f.close();
  }
});

for (const mode of ['new', 'existing'] as const) {
  test(`${mode} Main submission retains legacy links alongside host-published prepared files`, async () => {
    const f = fixture();
    const legacy = { name: 'linked.txt', uri: 'file:///workspace/linked.txt' };
    const published = {
      name: 'uploaded.txt',
      uri: 'file:///workspace/uploaded.txt',
      reference: {
        id: 'input-file-artifact',
        storeId: 'store',
        sessionId: mode === 'new' ? 'new-session' : 'existing',
        subjectId: 'user',
        scope: { kind: 'session' as const, id: mode === 'new' ? 'new-session' : 'existing' },
        hash: 'a'.repeat(64),
        size: '1',
        mediaType: 'text/plain',
      },
    };
    const preparations: unknown[] = [];
    Object.assign(f.port, {
      getInputFileImport: async () => {
        throw new ClientError('input_file_not_found');
      },
      uploadInputFile: async () => published,
      prepareWorkingInputs: async (input: unknown) => {
        preparations.push(input);
        return [published];
      },
    });
    try {
      await f.ready();
      await f.caller.invoke({ method: 'select', generation: 1, sessionId: 'existing' });
      await f.caller.invoke({
        method: 'input.files.begin',
        generation: 1,
        id: 'prepared',
        name: 'uploaded.txt',
        mediaType: 'text/plain',
        size: 1,
      });
      await f.caller.invoke({
        method: 'input.files.append',
        generation: 1,
        id: 'prepared',
        offset: 0,
        data: new Uint8Array([65]),
      });
      await f.caller.invoke({ method: 'input.files.finish', generation: 1, id: 'prepared' });
      const intent = { ...f.request.intent, files: [legacy] };
      const result = await f.caller.invoke(
        mode === 'new'
          ? { ...f.request, intent, fileIds: ['prepared'] }
          : {
              method: 'submit',
              generation: 1,
              sessionId: 'existing',
              intent,
              fileIds: ['prepared'],
            },
      );
      expect(result).toMatchObject({ phase: 'accepted' });
      expect(preparations).toHaveLength(1);
      expect(preparations[0]).toMatchObject({ files: [published] });
      expect(f.data.callers()[0]!.intent.request).toMatchObject({ files: [legacy, published] });
    } finally {
      await f.close();
    }
  });
}

test('single preparation draft follows workspace choices and allows no workspace selection', async () => {
  const f = fixture();
  try {
    const originalWorkspaces = f.port.listAllWorkspaces;
    f.port.listAllWorkspaces = async () => {
      const rows = await originalWorkspaces();
      return [...rows, { ...rows[0]!, id: 'w2' }];
    };
    await f.ready();
    const request = {
      method: 'draft.write' as const,
      generation: 1,
      sessionId: 'new-conversation',
      workspaceId: 'w',
      revision: 0,
      content: '准备草稿 雪🙂',
    };
    expect(decodeNativeRequest(request)).toEqual(request);
    const saved = await f.caller.invoke(request);
    expect(saved).toMatchObject({
      content: request.content,
      revision: 1,
      workspaceId: 'new-conversation',
      rootSessionId: 'new-conversation',
    });
    expect(
      await f.caller.invoke({
        method: 'draft.read',
        generation: 1,
        sessionId: 'new-conversation',
        workspaceId: 'w',
      }),
    ).toEqual(saved);
    for (const workspaceId of [undefined, 'w2'])
      expect(
        await f.caller.invoke({
          method: 'draft.read',
          generation: 1,
          sessionId: 'new-conversation',
          workspaceId,
        }),
      ).toEqual(saved);
    await expect(
      f.caller.invoke({
        method: 'draft.read',
        generation: 1,
        sessionId: 'new-conversation',
        workspaceId: 'unobserved',
      }),
    ).rejects.toMatchObject({ code: 'draft_association_unavailable' });
    f.port.listAllWorkspaces = async () => [];
    await f.caller.invoke({ method: 'directory', generation: 1 });
    expect(
      await f.caller.invoke({ method: 'draft.read', generation: 1, sessionId: 'new-conversation' }),
    ).toEqual(saved);
    expect(
      await f.caller.invoke({
        ...request,
        workspaceId: undefined,
        revision: 1,
        content: 'no selected workspace',
      }),
    ).toMatchObject({ revision: 2, content: 'no selected workspace' });
    await expect(f.caller.invoke({ ...request, generation: 2 })).rejects.toThrow();
    expect(f.counts()).toMatchObject({ creates: 0, starts: 0 });
    for (const preparationRevision of [-1, 1.5, '1'])
      expect(() => decodeNativeRequest({ ...f.request, preparationRevision })).toThrow(
        'invalid_native_request',
      );
    expect(decodeNativeRequest({ ...f.request, preparationRevision: 1 })).toMatchObject({
      preparationRevision: 1,
    });
  } finally {
    await f.close();
  }
});

test.each([
  false,
  true,
])('explicit retry uses the reserved first input after a confirmed permission failure (lost response: %s)', async (lost) => {
  const f = fixture();
  const source = {
    storeId: 'store',
    workspaceId: 'new-conversation',
    rootSessionId: 'new-conversation',
  };
  f.data.consumePreparation = () => {};
  try {
    await f.ready();
    f.data.save(source, 0, text);
    const request = { ...f.request, preparationRevision: 1 };
    if (lost) f.losePermission();
    else f.failPermission(true);
    const result = (await f.caller.invoke(request)) as NativeConversationResult;
    expect(result).toMatchObject({
      phase: lost ? 'unknown' : 'failed',
      stage: 'permission',
      creation: { input: { firstInputCommandId: request.intent.commandId } },
    });
    if (lost) expect(result.firstInputRetryToken).toBeUndefined();
    else expect(result.firstInputRetryToken).toBeString();
    f.failPermission(false);
    expect(await f.caller.invoke(request)).toEqual(result);
    expect(f.counts()).toMatchObject({ creates: 1, starts: 0 });
    await expect(
      f.caller.invoke({
        ...request,
        firstInputRetryToken: 'invented-token',
      }),
    ).rejects.toThrow('conversation_original_unresolved');
    const checked = (await f.caller.invoke({
      method: 'conversation.lookup',
      generation: 1,
      commandId: request.intent.commandId,
    })) as NativeConversationResult;
    expect(checked.phase).toBe('failed');
    expect(checked.firstInputRetryToken).toBeString();
    expect(f.counts()).toMatchObject({ creates: 1, starts: 0 });
    const corrected = f.data.save(source, 1, 'corrected draft');
    const retry = {
      ...request,
      preparationRevision: corrected.revision,
      firstInputRetryToken: checked.firstInputRetryToken,
      intent: { ...request.intent, content: corrected.content },
    };
    await expect(
      f.caller.invoke({
        ...retry,
        creation: { ...retry.creation, sessionId: 'other-session' },
      }),
    ).rejects.toThrow('conversation_original_unresolved');
    const accepted = await f.caller.invoke(retry);
    expect(accepted).toMatchObject({ phase: 'accepted', creation: checked.creation });
    expect(await f.caller.invoke(retry)).toEqual(accepted);
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1 });
  } finally {
    await f.close();
  }
});

test('a busy first-send retry preserves the unconsumed reservation and its explicit retry token', async () => {
  const f = fixture();
  f.data.consumePreparation = () => {};
  try {
    await f.ready();
    f.data.save(
      { storeId: 'store', workspaceId: 'new-conversation', rootSessionId: 'new-conversation' },
      0,
      text,
    );
    f.failPermission(true);
    const first = { ...f.request, preparationRevision: 1 };
    const failed = (await f.caller.invoke(first)) as NativeConversationResult;
    expect(failed.firstInputRetryToken).toBeString();
    f.failPermission(false);
    f.holdCreate();
    const competing = f.caller.invoke({
      ...f.request,
      creation: { ...f.request.creation, commandId: 'other-create', sessionId: 'other-session' },
      intent: { ...f.request.intent, commandId: 'other-first-input' },
    });
    try {
      while (f.counts().creates < 2) await new Promise((resolve) => setTimeout(resolve, 0));
      const retry = { ...first, firstInputRetryToken: failed.firstInputRetryToken };
      expect(await f.caller.invoke(retry)).toMatchObject({
        code: 'conversation_submission_pending',
        phase: 'failed',
        creation: failed.creation,
        firstInputRetryToken: failed.firstInputRetryToken,
      });
      expect(f.counts()).toMatchObject({ creates: 2, starts: 0 });
      f.releaseCreate();
      await competing;
      expect(await f.caller.invoke(retry)).toMatchObject({
        phase: 'accepted',
        creation: failed.creation,
      });
      expect(f.counts()).toMatchObject({ creates: 2, starts: 2 });
    } finally {
      f.releaseCreate();
      await competing;
    }
  } finally {
    await f.close();
  }
});

test('reserved first-input retry refuses a checkout changed since the original creation', async () => {
  const f = fixture();
  f.data.consumePreparation = () => {};
  const git = (...args: string[]) =>
    String(
      execFileSync(
        'git',
        ['-c', 'user.name=Native fixture', '-c', 'user.email=native@example.invalid', ...args],
        { cwd: f.root, encoding: 'utf8' },
      ),
    ).trim();
  try {
    git('init', '-b', 'main');
    git('commit', '--allow-empty', '-m', 'main');
    git('switch', '-c', 'dev');
    git('commit', '--allow-empty', '-m', 'dev');
    git('switch', 'main');
    await f.ready();
    f.data.save(
      { storeId: 'store', workspaceId: 'new-conversation', rootSessionId: 'new-conversation' },
      0,
      text,
    );
    f.failPermission(true);
    const request = { ...f.request, preparationRevision: 1, targetBranch: 'dev' };
    const failed = (await f.caller.invoke(request)) as NativeConversationResult;
    expect(failed.firstInputRetryToken).toBeString();
    expect(git('branch', '--show-current')).toBe('dev');
    git('switch', 'main');
    const head = git('rev-parse', 'HEAD');
    f.failPermission(false);
    expect(
      await f.caller.invoke({
        ...request,
        firstInputRetryToken: failed.firstInputRetryToken,
      }),
    ).toMatchObject({ phase: 'failed', creation: failed.creation, code: 'git_branch_unavailable' });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 0 });
    expect(git('branch', '--show-current')).toBe('main');
    expect(git('rev-parse', 'HEAD')).toBe(head);
  } finally {
    await f.close();
  }
});

test('first send reserves the exact input but keeps preparation through creation and input acceptance', async () => {
  const f = fixture();
  const source = {
    storeId: 'store',
    workspaceId: 'new-conversation',
    rootSessionId: 'new-conversation',
  };
  const consumed: string[] = [];
  f.data.consumePreparation = (revision, target, commandId) => {
    expect(f.counts().creates).toBe(1);
    expect(f.data.readId(target.id)).toEqual(target);
    const original = f.data.read(source);
    if (original.revision === revision) f.data.save(source, revision, '');
    consumed.push(commandId);
  };
  try {
    await f.ready();
    f.data.save(source, 0, text);
    const invalid = await f.caller.invoke({ ...f.request, preparationRevision: 0 });
    expect(invalid).toMatchObject({ phase: 'failed', code: 'draft_revision_conflict' });
    expect(f.counts()).toMatchObject({ creates: 0, starts: 0 });
    const result = await f.caller.invoke({
      ...f.request,
      intent: { ...f.request.intent, commandId: 'valid-preparation-send' },
      preparationRevision: 1,
    });
    expect(result).toMatchObject({
      phase: 'accepted',
      creation: { input: { firstInputCommandId: 'valid-preparation-send' }, phase: 'created' },
    });
    const getCommand = f.port.getCommand.bind(f.port);
    f.port.getCommand = async (id, options) => {
      const command = await getCommand(id, options);
      return id === 'valid-preparation-send'
        ? {
            ...command,
            status: 'rejected',
            receipt: { reason: 'fixture_rejected' },
          }
        : command;
    };
    expect(
      await f.caller.invoke({
        method: 'conversation.lookup',
        generation: 1,
        commandId: 'valid-preparation-send',
      }),
    ).toMatchObject({ phase: 'failed', code: 'fixture_rejected' });
    expect(consumed).toEqual([]);
    expect(f.data.read(source).content).toBe(text);
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1 });
  } finally {
    await f.close();
  }
});

test('unknown first creation retains the preparation and lookup never clears or resends it', async () => {
  const f = fixture();
  const source = {
    storeId: 'store',
    workspaceId: 'new-conversation',
    rootSessionId: 'new-conversation',
  };
  let consumed = 0;
  f.data.consumePreparation = () => {
    consumed++;
  };
  try {
    await f.ready();
    f.data.save(source, 0, text);
    f.loseCreate();
    const result = await f.caller.invoke({ ...f.request, preparationRevision: 1 });
    expect(result).toMatchObject({ phase: 'unknown', stage: 'create' });
    expect(f.data.read(source).content).toBe(text);
    expect(consumed).toBe(0);
    await f.caller.invoke({
      method: 'conversation.lookup',
      generation: 1,
      commandId: f.request.intent.commandId,
    });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 0 });
    expect(f.data.read(source).content).toBe(text);
    expect(consumed).toBe(0);
  } finally {
    await f.close();
  }
});

test('concurrent first sends share the original receipt and reserve its preparation revision until application', async () => {
  const f = fixture();
  const source = {
    storeId: 'store',
    workspaceId: 'new-conversation',
    rootSessionId: 'new-conversation',
  };
  f.data.consumePreparation = () => {};
  try {
    await f.ready();
    f.data.save(source, 0, text);
    f.holdCreate();
    const request = { ...f.request, preparationRevision: 1 };
    const first = f.caller.invoke(request);
    const duplicate = f.caller.invoke(request);
    const concurrent = {
      ...request,
      creation: { ...request.creation, commandId: 'other-create', sessionId: 'other-session' },
      intent: { ...request.intent, commandId: 'other-input' },
    };
    expect(await f.caller.invoke(concurrent)).toMatchObject({
      phase: 'failed',
      code: 'conversation_submission_pending',
    });
    for (let attempt = 0; attempt < 50 && !f.counts().creates; attempt++)
      await new Promise((resolve) => setTimeout(resolve, 1));
    expect(f.counts().creates).toBe(1);
    f.releaseCreate();
    expect(await first).toMatchObject({ phase: 'accepted' });
    expect(await duplicate).toEqual(await first);
    expect(await f.caller.invoke(concurrent)).toMatchObject({
      phase: 'failed',
      code: 'conversation_submission_pending',
    });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1 });
    expect(f.data.creation('other-create')).toBeUndefined();
    expect(f.data.read(source).content).toBe(text);
  } finally {
    f.releaseCreate();
    await f.close();
  }
});

test('switching existing conversations during preparation retires the undispatched input of the old scope', async () => {
  const f = fixture();
  const held = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  try {
    await f.ready();
    await f.caller.invoke({ method: 'select', generation: 1, sessionId: 'a' });
    const getView = f.port.getView.bind(f.port);
    f.port.getView = async (sessionId, options) => {
      if (sessionId === 'a') {
        started.resolve();
        await held.promise;
      }
      return getView(sessionId, options);
    };
    const sending = f.caller.invoke({
      method: 'submit',
      generation: 1,
      sessionId: 'a',
      intent: { ...f.request.intent, commandId: 'old-scope' },
    });
    await started.promise;
    await f.caller.invoke({ method: 'select', generation: 1, sessionId: 'b' });
    held.resolve();
    expect(await sending).toMatchObject({
      sessionId: 'a',
      phase: 'failed',
      error: 'native_selection_changed',
    });
    expect(f.data.caller('old-scope')?.phase).toBe('rejected');
    expect(
      await f.caller.invoke({
        method: 'submit',
        generation: 1,
        sessionId: 'b',
        intent: { ...f.request.intent, commandId: 'new-scope' },
      }),
    ).toMatchObject({ sessionId: 'b', phase: 'accepted' });
    expect(f.counts().starts).toBe(1);
  } finally {
    held.resolve();
    await f.close();
  }
});

test('a concurrent read of a prepared input cannot revoke its sole dispatch authority', async () => {
  const f = fixture();
  try {
    const journal = new NativeCallerJournal(f.port, f.data);
    const { intent } = f.request;
    await journal.prepare('a', intent);
    await expect(journal.lookup(intent.commandId)).rejects.toThrow('caller_submission_pending');
    expect(f.data.caller(intent.commandId)?.phase).toBe('submitting');
    const sending = journal.submit(intent.commandId);
    expect(await journal.lookup(intent.commandId)).toEqual(await sending);
    expect(f.counts()).toMatchObject({ creates: 0, starts: 1 });
  } finally {
    await f.close();
  }
});

test('existing conversations accept independent in-flight inputs without moving a later selection or changing either receipt', async () => {
  const f = fixture();
  const posted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    await f.ready();
    await f.caller.invoke({ method: 'select', generation: 1, sessionId: 'a' });
    const startRun = f.port.startRun.bind(f.port);
    f.port.startRun = async (sessionId, input, options) => {
      const receipt = await startRun(sessionId, input, options);
      if (sessionId === 'a') {
        posted.resolve();
        await release.promise;
      }
      return receipt;
    };
    const send = (sessionId: string) =>
      f.caller.invoke({
        method: 'submit',
        generation: 1,
        sessionId,
        intent: { ...f.request.intent, commandId: `input-${sessionId}` },
      });
    const first = send('a');
    await posted.promise;
    await f.caller.invoke({ method: 'select', generation: 1, sessionId: 'b' });
    expect(await send('b')).toMatchObject({
      phase: 'accepted',
      command: { id: 'input-b', sessionId: 'b' },
    });
    release.resolve();
    expect(await first).toMatchObject({
      phase: 'accepted',
      command: { id: 'input-a', sessionId: 'a' },
    });
    expect(f.caller.state().selection?.session.id).toBe('b');
    expect(f.data.caller('input-a')?.phase).toBe('accepted');
    expect(f.data.caller('input-b')?.phase).toBe('accepted');
    expect(f.counts().starts).toBe(2);
  } finally {
    release.resolve();
    await f.close();
  }
});

test('an edit during first creation owns a newer preparation and survives original handoff', async () => {
  const f = fixture();
  const source = {
    storeId: 'store',
    workspaceId: 'new-conversation',
    rootSessionId: 'new-conversation',
  };
  f.data.consumePreparation = (revision, target) => {
    expect(target.content).toBe(text);
    const original = f.data.read(source);
    if (original.revision === revision) f.data.save(source, revision, '');
  };
  try {
    await f.ready();
    f.data.save(source, 0, text);
    f.holdCreate();
    const sending = f.caller.invoke({ ...f.request, preparationRevision: 1 });
    for (let i = 0; i < 50 && f.counts().creates === 0; i++)
      await new Promise((resolve) => setTimeout(resolve, 1));
    expect(f.counts().creates).toBe(1);
    f.data.save(source, 1, 'later draft');
    f.releaseCreate();
    expect(await sending).toMatchObject({ phase: 'accepted' });
    expect(f.data.read(source)).toMatchObject({ revision: 2, content: 'later draft' });
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1 });
  } finally {
    f.releaseCreate();
    await f.close();
  }
});

test('projectless first sends share one directory and a retry or fresh caller keeps the workspace', async () => {
  const f = fixture(false, text, false, true);
  try {
    await f.ready();
    const base = join(f.root, 'projectless');
    expect(existsSync(base)).toBe(false);
    const sessionId = randomUUID();
    const workspaceId = sharedProjectlessWorkspaceId;
    const path = join(base, 'shared');
    const parked = join(f.root, 'parked');
    const request = {
      ...f.request,
      creation: { ...f.request.creation, sessionId, workspaceId },
      permissionMode: undefined,
    };
    f.failPermission(true);
    const failed = (await f.caller.invoke({
      ...request,
      intent: { ...request.intent, commandId: 'projectless-first' },
      permissionMode: 'accept_edits',
    })) as NativeConversationResult;
    expect(failed.phase).toBe('failed');
    expect(f.counts()).toMatchObject({ creates: 1, starts: 0 });
    expect(existsSync(path)).toBe(true);
    writeFileSync(join(path, 'marker.txt'), 'original directory');
    renameSync(path, parked);
    const missing = (await f.caller.invoke({
      ...request,
      intent: { ...request.intent, commandId: 'projectless-missing' },
    })) as NativeConversationResult;
    expect(missing).toMatchObject({ phase: 'failed', code: 'projectless_workspace_unavailable' });
    expect(existsSync(path)).toBe(false);
    renameSync(parked, path);
    f.failPermission(false);
    const accepted = (await f.caller.invoke(request)) as NativeConversationResult;
    expect(accepted.phase).toBe('accepted');
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1 });
    const secondId = randomUUID();
    const second = (await f.caller.invoke({
      ...request,
      creation: { ...request.creation, commandId: 'second-creation', sessionId: secondId },
      intent: { ...request.intent, commandId: 'second-input' },
    })) as NativeConversationResult;
    expect(second.phase).toBe('accepted');
    expect(f.counts()).toMatchObject({ creates: 2, starts: 2 });
    expect(readdirSync(base)).toEqual(['shared']);
    await f.caller.close();
    const reopened = f.createCaller();
    try {
      await reopened.invoke({ method: 'attach' });
      const directory = await reopened.invoke({ method: 'directory', generation: 1 });
      expect(directory).toMatchObject({
        sessions: expect.arrayContaining([
          expect.objectContaining({ id: sessionId, workspaceId }),
          expect.objectContaining({ id: secondId, workspaceId }),
        ]),
        workspaces: expect.arrayContaining([
          { id: workspaceId, rootUri: pathToFileURL(path).href, name: '不关联项目' },
        ]),
      });
      expect(await Bun.file(join(path, 'marker.txt')).text()).toBe('original directory');
    } finally {
      await reopened.close();
    }
  } finally {
    await f.close();
  }
});

test('created session retry sends the saved structured draft and retains its exact history span', async () => {
  const f = fixture();
  try {
    await f.ready();
    f.failPermission(true);
    expect(await f.caller.invoke(f.request)).toMatchObject({
      phase: 'failed',
      stage: 'permission',
    });
    f.failPermission(false);
    const references = [
      {
        id: 'ref',
        comment: '评论',
        source: {
          kind: 'message' as const,
          messageId: 'prior',
          quote: '原文',
          start: 0,
          end: 2,
          before: '',
          after: '',
        },
      },
    ];
    const scope = { storeId: 'store', workspaceId: 'w', rootSessionId: 'new-session' };
    const draftDocument = {
      content: '',
      references,
      browserAnnotations: [],
      annotationImageOffset: 0,
      outputFiles: [],
    };
    f.data.save(scope, f.data.read(scope).revision, '', [], 0, [], references);
    const commandId = 'ref-retry';
    const retry = decodeNativeRequest({
      ...f.request,
      draftDocument,
      intent: { ...f.request.intent, commandId, content: composeBrowserDraft(draftDocument) },
    });
    expect(await f.caller.invoke(retry)).toMatchObject({ phase: 'accepted' });
    expect(f.data.caller(commandId)?.intent.referenceSpan).toEqual(referenceSpan(draftDocument));
    expect(f.counts()).toMatchObject({ creates: 1, starts: 1 });
  } finally {
    await f.close();
  }
});

test('repeated first sends after project revocation keep the draft without creating sessions', async () => {
  const f = fixture();
  const source = {
    storeId: 'store',
    workspaceId: 'new-conversation',
    rootSessionId: 'new-conversation',
  };
  f.data.consumePreparation = () => {};
  try {
    await f.ready();
    f.data.save(source, 0, text);
    f.untrust();
    const read = f.port.getWorkspaceTrust.bind(f.port);
    f.port.getWorkspaceTrust = async (...args) => ({ ...(await read(...args)), revision: '7' });
    for (const i of [0, 1]) {
      const result = await f.caller.invoke({
        ...f.request,
        preparationRevision: 1,
        creation: { ...f.request.creation, commandId: 'create' + i, sessionId: 'session' + i },
        intent: { ...f.request.intent, commandId: 'input' + i },
      });
      expect(result).toMatchObject({
        phase: 'failed',
        stage: 'create',
        code: 'workspace_access_unavailable',
      });
      expect(f.counts()).toMatchObject({ creates: 0, starts: 0, trusts: 0 });
      expect(f.data.read(source).content).toBe(text);
    }
  } finally {
    await f.close();
  }
});
