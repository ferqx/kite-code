import { expect, test } from 'bun:test';
import { type AgentClient, ClientError, type SessionView } from '@kite-ai/client';
import { createDesktopController } from '../src/controller';
import { getSelectionPermissions } from './selection-permissions.fixture';

function view(id: string): SessionView {
  return {
    storeId: 'store',
    snapshotCursor: '0',
    session: {
      id,
      workspaceId: 'w',
      parentSessionId: null,
      title: id,
      controlRevision: '1',
      contextSelectionId: 'ctx',
      nextSeq: '0',
      deletedAt: null,
    },
    runs: [],
    messages: [],
    executions: [],
  };
}

test('execution publishes before held admission and an invalidated late admission cannot grant operations', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const execution: string[] = [],
    snapshots: string[] = [];
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['permission_controls'] },
    getView: async (id: string) => view(id),
    getSelectionPermissions,
    getPermissionMode: async () => {
      await gate;
      return { storeId: 'store', sessionId: 's' };
    },
    getWorkspaceTrust: async () => ({ readScopes: [] }),
    disposeNetwork() {},
  } as unknown as AgentClient;
  const controller = createDesktopController({
    admittedClient: client,
    onSnapshot: (value) => snapshots.push(value.sessionId),
    onExecutionObservation: (value) => execution.push(value.session.id),
  });
  const pending = controller.selectSession('s');
  try {
    await Bun.sleep(0);
    expect(execution).toEqual(['s']);
    expect(snapshots).toEqual([]);
    expect(controller.snapshot).toBeUndefined();
    controller.invalidateSelection();
    release();
    await pending;
    expect(controller.snapshot).toBeUndefined();
    expect(snapshots).toEqual([]);
  } finally {
    release();
    controller.disposeNetwork();
  }
});

test('independent execution read rejects a retired selection even when its transport ignores abort', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let hold = false;
  const seen: string[] = [];
  const client = {
    serverInfo: { storeId: 'store', capabilities: [] },
    disposeNetwork() {},
    async getView(id: string) {
      if (hold && id === 'old') await held;
      return view(id);
    },
  } as unknown as AgentClient;
  const controller = createDesktopController({
    admittedClient: client,
    onSnapshot() {},
    onExecutionObservation: (value) => seen.push(value.session.id),
  });
  await controller.selectSession('old');
  hold = true;
  const pending = controller.refreshExecution('old', new AbortController().signal);
  await controller.selectSession('new');
  release();
  await expect(pending).rejects.toThrow();
  expect(seen).toEqual(['old', 'new']);
  controller.disposeNetwork();
});

test('a missing workspace keeps live mode controls and requires a new trust read before restoring file authority', async () => {
  let missing = false;
  let trusted = true;
  let mode: 'auto' | 'accept_edits' | 'full' = 'full';
  const published: string[] = [];
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['permission_controls'] },
    async getView(id: string) {
      return view(id);
    },
    getSelectionPermissions,
    async getPermissionMode() {
      return {
        storeId: 'store',
        sessionId: 'root',
        scopeSessionId: 'root',
        mode,
        revision: mode === 'full' ? '1' : '2',
        defaultMode: 'auto',
        defaultRevision: '0',
      };
    },
    async setPermissionMode(
      sessionId: string,
      intent: import('@kite-ai/client').SetPermissionModeRequest,
    ) {
      expect(sessionId).toBe('root');
      expect(intent).toMatchObject({
        expectedStoreId: 'store',
        ifRevision: '1',
        ifDefaultRevision: '0',
      });
      mode = intent.mode;
      return {
        commandId: intent.commandId,
        kind: 'permission.mode',
        state: 'applied',
        receipt: {
          status: 'applied',
          sessionId,
          mode,
          revision: '2',
          defaultRevision: '0',
          makeDefault: false,
        },
      };
    },
    async getWorkspaceTrust() {
      if (missing) throw new ClientError('workspace_identity_unavailable');
      return {
        storeId: 'store',
        workspaceId: 'w',
        trusted,
        revision: 'restored',
        readScopes: [],
      };
    },
  } as unknown as AgentClient;
  const controller = createDesktopController({
    admittedClient: client,
    onSnapshot: (snapshot) => published.push(snapshot.sessionId),
  });
  expect((await controller.selectSession('root'))?.permissions?.trust.trusted).toBe(true);
  missing = true;
  const missingSnapshot = await controller.refreshSession('root');
  expect(missingSnapshot?.view.session.id).toBe('root');
  expect(missingSnapshot).toMatchObject({ workspaceUnavailable: true });
  expect(missingSnapshot?.permissions).toBeUndefined();
  expect(missingSnapshot?.permissionModeFacts?.mode).toMatchObject({ sessionId: 'root' });
  await expect(controller.setPermissionMode('full', false, 1)).rejects.toMatchObject({
    code: 'permission_observation_changed',
  });
  const observation = missingSnapshot!.permissionModeFacts!.observationId;
  await expect(controller.setWorkspaceTrust(true, observation)).rejects.toMatchObject({
    code: 'workspace_identity_unavailable',
  });
  expect(await controller.setPermissionMode('accept_edits', false, observation)).toMatchObject({
    state: 'applied',
    receipt: { mode: 'accept_edits' },
  });
  missing = false;
  trusted = false;
  const recovered = await controller.refreshSession('root');
  expect(recovered).not.toHaveProperty('workspaceUnavailable', true);
  expect(recovered?.permissions?.trust).toMatchObject({ trusted: false, revision: 'restored' });
  expect(published).toEqual(['root', 'root', 'root']);
});

test('only an unavailable workspace identity permits readonly selection; other permission failures remain failures', async () => {
  let failure = 'workspace_identity_unavailable';
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['permission_controls'] },
    getView: async (id: string) => view(id),
    getSelectionPermissions,
    getPermissionMode: async () => ({}),
    getWorkspaceTrust: async () => {
      throw new ClientError(failure);
    },
  } as unknown as AgentClient;
  const controller = createDesktopController({ admittedClient: client, onSnapshot() {} });
  await controller.selectSession('root');
  for (const code of ['network_unavailable', 'store_identity_mismatch', 'invalid_subject']) {
    failure = code;
    await expect(controller.refreshSession('root')).rejects.toMatchObject({ code });
    expect(controller.snapshot).toBeUndefined();
  }
});

test('without a workspace, an existing web approval keeps its original Run while a file approval stays closed', async () => {
  const web: import('@kite-ai/client').Interaction = {
    id: 'web',
    originStoreId: 'store',
    sessionId: 'root',
    presentationSessionId: 'root',
    ancestry: ['root'],
    runId: 'run',
    executionId: 'web-execution',
    attempt: 1,
    kind: 'approval',
    definitionId: 'web_fetch',
    definitionVersion: '1',
    inputDigest: 'digest',
    policyRevision: 'policy',
    requiredRefs: [],
    request: {},
    answer: null,
    revision: '1',
    acceptedDecisionRevision: null,
    state: 'pending',
  };
  const file = { ...web, id: 'file', executionId: 'file-execution', definitionId: 'files.write' };
  const submitted: string[] = [];
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['interactions', 'permission_controls'] },
    async getView() {
      return {
        ...view('root'),
        runs: [
          {
            id: 'run',
            sessionId: 'root',
            originStoreId: 'store',
            isActive: true,
            configuration: {
              snapshot: {},
              tools: [{ id: 'web_fetch', version: '1', extensionId: 'builtin.web' }],
            },
          },
        ],
      };
    },
    getSelectionPermissions,
    getPermissionMode: async () => ({}),
    async getWorkspaceTrust() {
      throw new ClientError('workspace_identity_unavailable');
    },
    async listInteractions() {
      return { interactions: [file, web], nextAfterId: null };
    },
    async answerInteraction(sessionId: string, id: string, input: { commandId: string }) {
      submitted.push(id);
      return {
        id: input.commandId,
        sessionId,
        originStoreId: 'store',
        status: 'applied',
        kind: 'interaction.answer',
        receipt: {
          outcome: 'answer_saved',
          interactionId: id,
          decisionRevision: '2',
          cancelled: false,
        },
      };
    },
  } as unknown as AgentClient;
  const desktop = createDesktopController({ admittedClient: client, onSnapshot() {} });
  await desktop.selectSession('root');
  const answer = { kind: 'approval', decision: 'approve', optionId: 'once' } as const;
  await expect(desktop.answerInteraction(file, answer)).rejects.toMatchObject({
    code: 'workspace_identity_unavailable',
  });
  await desktop.answerInteraction(web, answer);
  expect(submitted).toEqual([web.id]);
  expect(desktop.interactionSubmission(web)?.phase).toBe('accepted');
});

test('a retired missing-workspace trust read cannot publish into a later selection', async () => {
  let rejectOld!: (error: unknown) => void;
  let reads = 0;
  const visible: string[] = [];
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['permission_controls'] },
    getView: async (id: string) => view(id),
    getSelectionPermissions,
    getPermissionMode: async () => ({}),
    getWorkspaceTrust: async () => {
      if (++reads === 1)
        return new Promise((_, reject) => {
          rejectOld = reject;
        });
      return { readScopes: [], trusted: false };
    },
  } as unknown as AgentClient;
  const controller = createDesktopController({
    admittedClient: client,
    onSnapshot: (snapshot) => visible.push(snapshot.sessionId),
  });
  const old = controller.selectSession('old');
  while (!rejectOld) await Bun.sleep(1);
  await controller.selectSession('new');
  rejectOld(new ClientError('workspace_identity_unavailable'));
  await old;
  expect(controller.snapshot?.sessionId).toBe('new');
  expect(controller.snapshot?.workspaceUnavailable).toBeUndefined();
  expect(visible).toEqual(['new']);
});

test('session activation reuses the reconciled view while ordinary refresh remains read-only', async () => {
  const calls: string[] = [];
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['session_reconciliation'] },
    async reconcileSessionState(id: string) {
      calls.push(`reconcile:${id}`);
      return view(id);
    },
    async getView(id: string) {
      calls.push(`read:${id}`);
      return view(id);
    },
  } as unknown as AgentClient;
  const controller = createDesktopController({
    admittedClient: client,
    onSnapshot(snapshot) {
      calls.push(`publish:${snapshot.sessionId}`);
    },
  });
  await controller.selectSession('root');
  expect(calls).toEqual(['reconcile:root', 'publish:root']);
  calls.length = 0;
  await controller.refreshSession('root');
  expect(calls).toEqual(['read:root', 'publish:root']);
});

test('failed reconciliation retains readable history and reports the failure', async () => {
  const errors: unknown[] = [];
  const failure = Error('session_reconciliation_unavailable');
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['session_reconciliation'] },
    async reconcileSessionState() {
      throw failure;
    },
    async getView(id: string) {
      return view(id);
    },
  } as unknown as AgentClient;
  const controller = createDesktopController({
    admittedClient: client,
    onSnapshot() {},
    onError(error) {
      errors.push(error);
    },
  });
  await expect(controller.selectSession('root')).rejects.toThrow(failure.message);
  expect(controller.snapshot?.sessionId).toBe('root');
  expect(errors).toEqual([failure]);
});

test('a retired activation cannot publish old history after its reconciliation returns late', async () => {
  let release!: () => void;
  const reads: string[] = [];
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['session_reconciliation'] },
    reconcileSessionState(id: string) {
      return id === 'old'
        ? new Promise<void>((resolve) => {
            release = resolve;
          })
        : Promise.resolve();
    },
    async getView(id: string) {
      reads.push(id);
      return view(id);
    },
  } as unknown as AgentClient;
  const controller = createDesktopController({ admittedClient: client, onSnapshot() {} });
  const old = controller.selectSession('old');
  await controller.selectSession('new');
  release();
  await old;
  expect(reads).toEqual(['new']);
  expect(controller.snapshot?.sessionId).toBe('new');
});
test('retired old view cannot enter cache or overwrite new selection; disposal never stops service', async () => {
  let release!: (value: SessionView) => void;
  let stopped = 0;
  let disposed = 0;
  const client = {
    serverInfo: { storeId: 'store' },
    getView(id: string) {
      return id === 'old'
        ? new Promise<SessionView>((resolve) => {
            release = resolve;
          })
        : Promise.resolve(view(id));
    },
    disposeNetwork() {
      disposed++;
    },
  } as unknown as AgentClient;
  const visible: string[] = [];
  const controller = createDesktopController({
    admittedClient: client,
    maxCachedObjects: 4,
    maxCacheBytes: 2048,
    onSnapshot(snapshot) {
      visible.push(snapshot.sessionId);
    },
    async stopPairedService() {
      stopped++;
    },
  });
  const old = controller.selectSession('old');
  await controller.selectSession('new');
  release(view('old'));
  await old;
  expect(controller.snapshot?.sessionId).toBe('new');
  expect(visible).toEqual(['new']);
  expect(controller.cachedObjectCount).toBe(1);
  expect(controller.cachedBytes).toBeLessThanOrEqual(2048);
  controller.disposeNetwork();
  expect(disposed).toBe(1);
  expect(stopped).toBe(0);
  await controller.stopPairedService();
  expect(stopped).toBe(1);
});

test('unknown action receipt retains its original intent for lookup and never rebinds it on selection', async () => {
  const action = {
    actionId: 'external.action',
    definitionVersion: '1',
    label: 'Act',
    input: { original: true },
  };
  const client = {
    serverInfo: { storeId: 'store' },
    async getView(id: string) {
      return view(id);
    },
    async queryExtension() {
      return [
        {
          extensionId: 'external',
          contentType: 'unknown',
          contentVersion: 99,
          summary: 'Result',
          payload: null,
          artifactRefs: [],
          actions: [action],
        },
      ];
    },
    async listExtensions() {
      return [
        {
          extensionId: 'external',
          actions: [{ id: action.actionId, version: '1', inputSchema: {} }],
        },
      ];
    },
    async invokeExtension() {
      throw new Error('receipt lost');
    },
  } as unknown as AgentClient;
  const controller = createDesktopController({ admittedClient: client, onSnapshot() {} });
  await controller.selectSession('original', [
    { extensionId: 'external', queryId: 'read', input: {} },
  ]);
  await expect(controller.invokeAction(action)).rejects.toThrow('receipt lost');
  const saved = controller.lastActionIntent;
  await controller.selectSession('other');
  expect(controller.lastActionIntent).toEqual(saved);
  expect(saved).toMatchObject({
    sessionId: 'original',
    intent: { expectedStoreId: 'store', input: action.input },
  });
  expect(saved?.intent.commandId.length).toBeGreaterThan(0);
});

test('100 rapid selections cancel retired pure GET chains and disposal aborts the last pending refresh', async () => {
  const active = new Set<AbortSignal>(),
    signals: AbortSignal[] = [],
    followup: string[] = [],
    visible: string[] = [],
    errors: unknown[] = [];
  const held = new Map<string, (value: SessionView) => void>();
  const check = (id: string, signal: AbortSignal) => {
    expect(signal.aborted).toBe(false);
    followup.push(id);
  };
  let disposed = 0;
  const client = {
    serverInfo: {
      storeId: 'store',
      capabilities: ['interactions', 'context', 'permission_controls'],
    },
    getView(id: string, { signal }: { signal: AbortSignal }) {
      active.add(signal);
      signals.push(signal);
      return new Promise<SessionView>((resolve, reject) => {
        const abort = () => {
          active.delete(signal);
          reject(signal.reason);
        };
        signal.addEventListener('abort', abort, { once: true });
        held.set(id, (value) => {
          signal.removeEventListener('abort', abort);
          active.delete(signal);
          resolve(value);
        });
      });
    },
    async queryExtension(
      id: string,
      _extension: string,
      _query: string,
      _input: unknown,
      { signal }: { signal: AbortSignal },
    ) {
      check(id, signal);
      return [];
    },
    async listInteractions(id: string, _input: unknown, { signal }: { signal: AbortSignal }) {
      check(id, signal);
      return { interactions: [], nextAfterId: null };
    },
    async getContext(id: string, _input: unknown, { signal }: { signal: AbortSignal }) {
      check(id, signal);
      return { messages: [], resultSources: [] };
    },
    getSelectionPermissions,
    async getPermissionMode(id: string, { signal }: { signal: AbortSignal }) {
      check(id, signal);
      return { mode: 'auto' };
    },
    async getWorkspaceTrust(_id: string, { signal }: { signal: AbortSignal }) {
      check('s-99', signal);
      return { readScopes: [] };
    },
    async getCommand(_id: string, { signal }: { signal: AbortSignal }) {
      check('s-99', signal);
      return { id: 'command', sessionId: 's-99', originStoreId: 'store' };
    },
    disposeNetwork() {
      disposed++;
    },
  } as unknown as AgentClient;
  const controller = createDesktopController({
    admittedClient: client,
    readActiveCommandOnSelect: true,
    onSnapshot: (snapshot) => visible.push(snapshot.sessionId),
    onError: (error) => errors.push(error),
  });
  const reads = Array.from({ length: 100 }, (_, index) =>
    controller.selectSession(`s-${index}`, [
      { extensionId: 'fixture', queryId: 'read', input: {} },
    ]),
  );
  expect(active.size).toBe(1);
  expect(signals.filter((signal) => signal.aborted)).toHaveLength(99);
  const last = view('s-99');
  last.runs = [{ id: 'run', isActive: true, originCommandId: 'command' }] as SessionView['runs'];
  held.get('s-99')!(last);
  await Promise.all(reads);
  expect(followup).toEqual(Array(6).fill('s-99'));
  expect(visible).toEqual(['s-99']);
  expect(controller.cachedObjectCount).toBe(1);
  expect(errors).toEqual([]);
  const refresh = controller.refreshSession('s-99');
  expect(active.size).toBe(1);
  controller.disposeNetwork();
  await refresh;
  expect(active.size).toBe(0);
  expect(signals.at(-1)!.aborted).toBe(true);
  expect(disposed).toBe(1);
  expect(errors).toEqual([]);
  await expect(controller.refreshSession('s-99')).rejects.toThrow('controller_disposed');
  expect(signals).toHaveLength(101);
});

test('retired parallel permission reads share cancellation and cannot replace the newer proof', async () => {
  let release!: (value: unknown) => void;
  const trustReads: string[] = [],
    errors: unknown[] = [];
  const signals: AbortSignal[] = [];
  const trustSignals: AbortSignal[] = [];
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['permission_controls'] },
    async getView(id: string) {
      return { ...view(id), session: { ...view(id).session, workspaceId: `w-${id}` } };
    },
    getSelectionPermissions,
    getPermissionMode(id: string, { signal }: { signal: AbortSignal }) {
      signals.push(signal);
      return id === 'old'
        ? new Promise((resolve) => {
            release = resolve;
          })
        : Promise.resolve({ mode: 'auto', revision: 'new' });
    },
    async getWorkspaceTrust(id: string, { signal }: { signal: AbortSignal }) {
      trustReads.push(id);
      trustSignals.push(signal);
      return { readScopes: [] };
    },
  } as unknown as AgentClient;
  const controller = createDesktopController({
    admittedClient: client,
    onSnapshot() {},
    onError: (error) => errors.push(error),
  });
  const old = controller.selectSession('old');
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await controller.selectSession('new');
  expect(signals[0]!.aborted).toBe(true);
  expect(trustSignals[0]).toBe(signals[0]);
  expect(trustSignals[0]!.aborted).toBe(true);
  const readsBeforeRelease = [...trustReads];
  release({ mode: 'full', revision: 'old' });
  await old;
  expect(trustReads).toEqual(['w-old', 'w-new']);
  expect(trustReads).toEqual(readsBeforeRelease);
  expect(controller.snapshot?.permissions?.mode.revision).toBe('new');
  expect(controller.cachedObjectCount).toBe(1);
  expect(errors).toEqual([]);
});

test('selection starts independent metadata reads together and waits for all before publishing', async () => {
  const started: string[] = [],
    published: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const read = async <T>(name: string, value: T) => {
    started.push(name);
    await held;
    return value;
  };
  const client = {
    serverInfo: {
      storeId: 'store',
      capabilities: ['interactions', 'context', 'permission_controls'],
    },
    async getView(id: string) {
      return view(id);
    },
    queryExtension: () => read('extension', []),
    listInteractions: () => read('interactions', { interactions: [], nextAfterId: null }),
    getContext: () => read('context', { messages: [], resultSources: [] }),
    getSelectionPermissions,
    getPermissionMode: () => read('mode', { mode: 'auto' }),
    getWorkspaceTrust: () => read('trust', { readScopes: [] }),
    disposeNetwork() {},
  } as unknown as AgentClient;
  const controller = createDesktopController({
    admittedClient: client,
    onSnapshot: (snapshot) => published.push(snapshot.sessionId),
  });
  const selection = controller.selectSession('s', [
    { extensionId: 'fixture', queryId: 'read', input: {} },
  ]);
  try {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual(['extension', 'interactions', 'context', 'mode', 'trust']);
    expect(published).toEqual([]);
    expect(controller.snapshot).toBeUndefined();
  } finally {
    release();
  }
  await selection;
  expect(published).toEqual(['s']);
  controller.disposeNetwork();
});

test('lost answer response retains exact pending child source and reconciles original command without replay', async () => {
  const card: import('@kite-ai/client').Interaction = {
    id: 'i',
    originStoreId: 'store',
    sessionId: 'child',
    presentationSessionId: 'root',
    ancestry: ['root', 'child'],
    runId: 'r',
    executionId: 'e',
    attempt: 1,
    kind: 'approval',
    definitionId: 'file.write',
    definitionVersion: '1',
    inputDigest: 'digest',
    policyRevision: 'policy',
    requiredRefs: [],
    request: { path: 'actual.txt' },
    answer: null,
    revision: '7',
    acceptedDecisionRevision: null,
    state: 'pending',
  };
  let mutations = 0;
  let queried = '';
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['interactions'] },
    async getView(id: string) {
      return view(id);
    },
    async listInteractions(id: string) {
      return { interactions: id === 'root' ? [card] : [], nextAfterId: null };
    },
    async answerInteraction() {
      mutations++;
      throw new Error('lost');
    },
    async getCommand(id: string) {
      queried = id;
      return {
        id,
        originStoreId: 'store',
        sessionId: 'root',
        status: 'applied',
        kind: 'interaction.answer',
        receipt: {
          outcome: 'answer_saved',
          interactionId: card.id,
          decisionRevision: (BigInt(card.revision) + 1n).toString(),
          cancelled: false,
        },
        cancelRequestedAt: null,
      };
    },
  } as unknown as AgentClient;
  const controller = createDesktopController({ admittedClient: client, onSnapshot() {} });
  await controller.selectSession('root');
  await expect(
    controller.answerInteraction(card, { kind: 'approval', decision: 'approve', optionId: 'once' }),
  ).rejects.toThrow('lost');
  const frozen = controller.interactionSubmission(card)!;
  expect(frozen.phase).toBe('unknown');
  expect(frozen.interaction.sessionId).toBe('child');
  await controller.selectSession('different');
  await expect(
    controller.answerInteraction(card, { kind: 'approval', decision: 'deny' }),
  ).rejects.toThrow('interaction_answer_already_saved');
  expect(mutations).toBe(1);
  await controller.lookupInteractionAnswer(card);
  expect(queried).toBe(frozen.intent.commandId);
  expect(controller.interactionSubmissions[0]?.intent).toEqual(frozen.intent);
  expect(controller.interactionSubmission(card)?.phase).toBe('accepted');
});

test('plan answer requires actual request metadata and rejects permission mode fields before saving any intent', async () => {
  const card: import('@kite-ai/client').Interaction = {
    id: 'plan',
    originStoreId: 'store',
    sessionId: 's',
    presentationSessionId: 's',
    ancestry: ['s'],
    runId: 'r',
    executionId: 'e',
    attempt: 1,
    kind: 'plan_review',
    definitionId: 'fixture.plan',
    definitionVersion: '1',
    inputDigest: 'digest',
    policyRevision: 'policy',
    requiredRefs: [],
    request: {
      planId: 'actual',
      version: 'v2',
      digest: 'actual-digest',
      content: 'Exact plan',
    },
    answer: null,
    revision: '1',
    acceptedDecisionRevision: null,
    state: 'pending',
  };
  let mutations = 0;
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['interactions'] },
    async getView() {
      return view('s');
    },
    async listInteractions() {
      return { interactions: [card], nextAfterId: null };
    },
    async answerInteraction(_root: string, _id: string, input: { commandId: string }) {
      mutations++;
      return {
        id: input.commandId,
        sessionId: 's',
        originStoreId: 'store',
        status: 'applied',
        kind: 'interaction.answer',
        receipt: {
          outcome: 'answer_saved',
          interactionId: card.id,
          decisionRevision: (BigInt(card.revision) + 1n).toString(),
          cancelled: false,
        },
        cancelRequestedAt: null,
      };
    },
  } as unknown as AgentClient;
  const desktop = createDesktopController({ admittedClient: client, onSnapshot() {} });
  await desktop.selectSession('s');
  await expect(
    desktop.answerInteraction(card, {
      kind: 'plan_review',
      decision: 'approve',
      mode: 'auto',
    } as unknown as NonNullable<typeof card.answer>),
  ).rejects.toThrow('interaction_answer_invalid');
  await expect(
    desktop.answerInteraction(card, {
      kind: 'plan_review',
      decision: 'approve',
      mode: 'full',
    } as unknown as NonNullable<typeof card.answer>),
  ).rejects.toThrow('interaction_answer_invalid');
  expect(mutations).toBe(0);
  expect(desktop.interactionSubmissions).toEqual([]);
  await desktop.answerInteraction(card, {
    kind: 'plan_review',
    decision: 'approve',
  });
  expect(mutations).toBe(1);
  expect(desktop.interactionSubmission(card)?.intent.answer).toEqual({
    kind: 'plan_review',
    decision: 'approve',
  });
});

test('more than 128 independent completed user answers never exhaust controller admission; selected observation excludes unrelated history', async () => {
  const cards = Array.from({ length: 140 }, (_, index): import('@kite-ai/client').Interaction => ({
    id: `card-${index}`,
    originStoreId: 'store',
    sessionId: `session-${index}`,
    presentationSessionId: `session-${index}`,
    ancestry: [`session-${index}`],
    runId: `run-${index}`,
    executionId: `execution-${index}`,
    attempt: 1,
    kind: 'approval',
    definitionId: 'fixture',
    definitionVersion: '1',
    inputDigest: 'digest',
    policyRevision: 'policy',
    requiredRefs: [],
    request: {},
    answer: null,
    revision: '1',
    acceptedDecisionRevision: null,
    state: 'pending',
  }));
  const sent = new Set<string>();
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['interactions'] },
    getView: async (id: string) => view(id),
    listInteractions: async (id: string) => ({
      interactions: cards.filter((card) => card.sessionId === id),
      nextAfterId: null,
    }),
    async answerInteraction(sessionId: string, id: string, input: { commandId: string }) {
      if (sent.has(input.commandId)) throw Error('duplicate post');
      sent.add(input.commandId);
      return {
        id: input.commandId,
        originStoreId: 'store',
        sessionId,
        kind: 'interaction.answer',
        status: 'applied',
        receipt: {
          outcome: 'answer_saved',
          interactionId: id,
          decisionRevision: '2',
          cancelled: false,
        },
        cancelRequestedAt: null,
      };
    },
  } as unknown as AgentClient;
  const c = createDesktopController({ admittedClient: client, onSnapshot() {} });
  const answer = { kind: 'approval' as const, decision: 'deny' as const };
  for (const card of cards) {
    await c.selectSession(card.sessionId);
    await c.answerInteraction(card, answer);
  }
  expect(sent.size).toBe(140);
  expect(c.interactionSubmissions).toHaveLength(140);
  expect(c.observedInteractionSubmissions(view('session-139'))).toHaveLength(1);
  expect(c.observedInteractionSubmissions(view('other'))).toHaveLength(0);
  const original = c.interactionSubmission(cards[0]!)!;
  expect(c.interactionSubmissionByCommand(original.intent.commandId)).toEqual(original);
  await expect(c.answerInteraction(cards[0]!, answer)).rejects.toThrow(
    'interaction_answer_already_saved',
  );
  expect(sent.size).toBe(140);
});
