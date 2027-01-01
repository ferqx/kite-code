import { expect, test } from 'bun:test';
import {
  type AgentClient,
  ClientError,
  type Command,
  type Execution,
  type Run,
  type SelectedContextPage,
} from '@kite-ai/client';
import { NativeCompression } from '../electron/compression';
import { NativeContext } from '../electron/context';
import { decodeNativeRequest } from '../electron/native-ipc';

function fixture() {
  const scope = { generation: 1, selection: 1, storeId: 'store', sessionId: 's', workspaceId: 'w' };
  let child = false,
    active = false,
    failed = false,
    compressionId: string | null = null;
  let posts = 0,
    lookups = 0;
  let runs: Run[] = [],
    executions: Execution[] = [],
    archivedRun: Run | undefined;
  const runReads: string[] = [];
  let input:
    | { commandId: string; focus?: string; expectedCompressionId?: string | null }
    | undefined;
  const page = () =>
    ({
      selection: {
        id: 'selection',
        sessionId: 's',
        previousSelectionId: null,
        boundaryMessageId: null,
        boundarySeq: '0',
        tailFromSeq: '0',
        ranges: [],
      },
      highWaterSeq: '2',
      snapshotCursor: '3',
      messages: [],
      resultSources: [],
      nextAfterSeq: null,
      nextAfterSourceId: null,
      ...(compressionId ? { compression: { id: compressionId } } : {}),
    }) as SelectedContextPage;
  const client = {
    serverInfo: { storeId: 'store', capabilities: ['context', 'commands'] },
    getContext: async () => page(),
    listAllBackgroundExecutions: async () => [],
    getView: async () => {
      if (failed) throw new ClientError('worker_unavailable');
      return {
        storeId: 'store',
        session: {
          id: 's',
          rootSessionId: child ? 'parent' : 's',
          parentSessionId: child ? 'parent' : null,
          workspaceId: 'w',
          contextSelectionId: 'selection',
          deletedAt: null,
        },
        executions,
        runs: active ? [...runs, { isActive: true }] : runs,
      };
    },
    async getRun(runId: string) {
      runReads.push(runId);
      if (!archivedRun) throw new ClientError('run_not_found', 'run_not_found', 404);
      return archivedRun;
    },
    async compressContext(_id: string, value: typeof input) {
      posts++;
      input = value;
      throw new ClientError('network_outcome_unknown');
    },
    async resetCompressionContext(_id: string, value: NonNullable<typeof input>) {
      posts++;
      input = value;
      return {
        id: value.commandId,
        sessionId: 's',
        originStoreId: 'store',
        kind: 'context.compression.reset',
        status: 'applied',
        receipt: { outcome: 'no_active_compression' },
        cancelRequestedAt: null,
      };
    },
    async getCommand(id: string) {
      lookups++;
      return {
        id,
        sessionId: 's',
        originStoreId: 'store',
        kind: 'context.compress',
        status: 'applied',
        receipt: null,
        cancelRequestedAt: null,
      };
    },
  } as unknown as AgentClient;
  const host = new NativeContext(
    client,
    () => ({ ...scope }),
    () => {},
  );
  return {
    host,
    client,
    scope,
    page,
    get posts() {
      return posts;
    },
    get lookups() {
      return lookups;
    },
    get input() {
      return input;
    },
    runReads,
    set runs(value: Run[]) {
      runs = value;
    },
    set executions(value: Execution[]) {
      executions = value;
    },
    set archivedRun(value: Run | undefined) {
      archivedRun = value;
    },
    set child(value: boolean) {
      child = value;
    },
    set active(value: boolean) {
      active = value;
    },
    set failed(value: boolean) {
      failed = value;
    },
    set compressionId(value: string | null) {
      compressionId = value;
    },
  };
}
async function code(promise: Promise<unknown>) {
  try {
    await promise;
    return 'success';
  } catch (error) {
    return (error as { code: string }).code;
  }
}
test('composer compression preserves the open Context observation and reconciles a lost reply without replay', async () => {
  const f = fixture();
  const request = {
    method: 'context.compressCurrent',
    generation: 1,
    sessionId: 's',
    viewSelection: 1,
    commandId: 'composer-compression',
    modelId: 'chosen.model',
    reasoningEffort: 'low',
  } as const;
  expect(decodeNativeRequest(request)).toEqual(request);
  expect(() => decodeNativeRequest({ ...request, focus: 'untrusted' })).toThrow(
    'invalid_native_request',
  );
  expect(() => decodeNativeRequest({ ...request, viewSelection: 0 })).toThrow(
    'invalid_native_request',
  );
  expect(() => decodeNativeRequest({ ...request, commandId: 'invalid/id' })).toThrow(
    'invalid_native_request',
  );
  const facts = await f.host.read('s');
  const submit = () =>
    f.host.compressCurrent(
      request.sessionId,
      request.viewSelection,
      'selection',
      request.commandId,
      { modelId: request.modelId, reasoningEffort: request.reasoningEffort },
    );
  expect(await code(submit())).toBe('network_outcome_unknown');
  expect(
    await code(
      Promise.resolve().then(() =>
        f.host.compressCurrent('s', 1, 'selection', request.commandId, { modelId: 'other' }),
      ),
    ),
  ).toBe('compression_intent_already_saved');
  expect(await submit()).toMatchObject({ id: request.commandId, status: 'applied' });
  expect([f.posts, f.lookups]).toEqual([1, 1]);
  expect(await f.host.maintainCompression(facts.observationId, 'reset')).toMatchObject({
    status: 'applied',
  });
  const intent = f.host.compressionSubmissions[0]!;
  expect(intent.intent.focusBytes).toBe(0);
  expect(intent.intent.commandId).toBe(request.commandId);
  expect(intent.intent).toMatchObject({ modelId: 'chosen.model', reasoningEffort: 'low' });
  expect(await f.host.lookupCompression(intent.intent.commandId)).toMatchObject({
    status: 'applied',
  });
  f.compressionId = 'different-compression-point';
  expect(await submit()).toMatchObject({ id: request.commandId, status: 'applied' });
  expect([f.posts, f.lookups]).toEqual([2, 2]);

  const changed = fixture();
  const preparing = changed.host.compressCurrent('s', 1, 'selection');
  changed.scope.selection++;
  expect(await code(preparing)).toBe('native_selection_changed');
  expect(await code(changed.host.compressCurrent('s', 1, 'selection'))).toBe(
    'native_selection_changed',
  );
  expect(changed.posts).toBe(0);
});
test('Native compression freezes full focus and original command; lost answer can only query that ID after view change', async () => {
  const f = fixture(),
    focus = `${'完整说明。'.repeat(3000)} FULL_FOCUS_TAIL`,
    facts = await f.host.read('s');
  expect(await code(f.host.maintainCompression(facts.observationId, 'compress', focus))).toBe(
    'network_outcome_unknown',
  );
  expect(f.input?.focus).toBe(focus);
  expect(f.posts).toBe(1);
  const intent = f.host.compressionSubmissions[0]!;
  expect(intent.intent.focusBytes).toBe(Buffer.byteLength(focus));
  expect(intent.phase).toBe('unknown');
  f.scope.sessionId = 'other';
  f.scope.selection++;
  await f.host.lookupCompression(intent.intent.commandId);
  expect(f.lookups).toBe(1);
  expect(f.posts).toBe(1);
  // An explicit exact lookup retains only that verified result in the frame.
  expect(f.host.compressionSubmissions[0]?.phase).toBe('applied');
});
test('Native compression refuses child/active/failed refresh/stale compression locally; null reset is explicit original scoped command', async () => {
  for (const kind of ['child', 'active', 'failed', 'compressionId'] as const) {
    const f = fixture(),
      facts = await f.host.read('s');
    if (kind === 'compressionId') f.compressionId = 'changed';
    else f[kind] = true;
    expect(await code(f.host.maintainCompression(facts.observationId, 'reset'))).toBe(
      kind === 'child'
        ? 'child_session_readonly'
        : kind === 'active'
          ? 'input_busy'
          : kind === 'failed'
            ? 'worker_unavailable'
            : 'compression_selection_changed',
    );
    expect(f.posts).toBe(0);
  }
  const f = fixture(),
    facts = await f.host.read('s');
  await f.host.maintainCompression(facts.observationId, 'reset');
  expect(f.posts).toBe(1);
  expect(f.input?.expectedCompressionId).toBeNull();
  expect(f.host.compressionSubmissions[0]?.phase).toBe('applied');
  expect(() =>
    decodeNativeRequest({
      method: 'context.compress',
      generation: 1,
      observationId: 1,
      focus: 'ok',
      expectedStoreId: 'other',
    }),
  ).toThrow('invalid_native_request');
  expect(() =>
    decodeNativeRequest({
      method: 'context.resetCompression',
      generation: 1,
      observationId: 1,
      expectedCompressionId: 'other',
    }),
  ).toThrow('invalid_native_request');
});
test('manual compression allows an uncertain historical Shell read only after verifying its finished Run', async () => {
  const shellRead: Execution = {
    id: 'old-shell-read',
    sessionId: 's',
    runId: 'old-run',
    originStoreId: 'store',
    kind: 'tool',
    definitionId: 'shell.read',
    definitionVersion: '1',
    status: 'outcome_unknown',
    result: null,
    resultRevision: '1',
    cancelRequestedAt: null,
  };
  const finished: Run = {
    id: 'old-run',
    sessionId: 's',
    originStoreId: 'store',
    originCommandId: 'old-input',
    status: 'cancelled',
    isActive: false,
    createdAt: 100,
    finishedAt: 200,
    reason: 'service_shutdown',
  };

  for (const fromView of [true, false]) {
    const f = fixture();
    const facts = await f.host.read('s');
    f.executions = [shellRead];
    if (fromView) f.runs = [finished];
    else f.archivedRun = finished;
    const compress = fromView
      ? f.host.maintainCompression(facts.observationId, 'compress')
      : f.host.compressCurrent('s', 1, 'selection');
    expect(await code(compress)).toBe('network_outcome_unknown');
    expect(f.posts).toBe(1);
    expect(f.runReads).toEqual(fromView ? [] : [finished.id]);
    expect((await f.client.getView('s')).executions).toEqual([shellRead]);
  }

  const background: Execution = {
    ...shellRead,
    kind: 'job',
    definitionId: 'shell.command',
    runId: null,
    parentExecutionId: 'original-start',
    authorization: { dispatched: true },
    status: 'running',
  };
  const idle = fixture();
  idle.executions = [background];
  expect(await code(idle.host.compressCurrent('s', 1, 'selection'))).toBe(
    'network_outcome_unknown',
  );
  expect(idle.posts).toBe(1);
  expect(idle.runReads).toHaveLength(0);
  for (const [execution, run, reason] of [
    [{ ...background, status: 'planned' }, finished, 'compression_execution_active'],
    [{ ...background, cancelRequestedAt: 123 }, finished, 'compression_execution_active'],
    [
      { ...background, status: 'outcome_unknown' },
      finished,
      'compression_execution_outcome_unknown',
    ],
    [
      { ...background, authorization: { dispatched: false } },
      finished,
      'compression_execution_active',
    ],
    [{ ...background, sessionId: 'other' }, finished, 'compression_execution_active'],
    [
      { ...shellRead, definitionId: 'shell.execute' },
      finished,
      'compression_execution_outcome_unknown',
    ],
    [{ ...shellRead, status: 'running' }, finished, 'compression_execution_active'],
    [shellRead, { ...finished, isActive: true, status: 'running' }, 'compression_run_active'],
    [shellRead, { ...finished, originStoreId: 'foreign' }, 'compression_shell_read_unverified'],
    [shellRead, undefined, 'compression_shell_read_unverified'],
  ] as const) {
    const f = fixture();
    f.executions = [execution];
    if (run?.isActive) f.runs = [run];
    else f.archivedRun = run;
    expect(await code(f.host.compressCurrent('s', 1, 'selection'))).toBe(reason);
    expect(f.posts).toBe(0);
  }

  const retry = fixture();
  retry.active = true;
  expect(await code(retry.host.compressCurrent('s', 1, 'selection', 'first-try'))).toBe(
    'compression_run_active',
  );
  expect(retry.host.compressionSubmissions).toEqual([]);
  retry.active = false;
  expect(await code(retry.host.compressCurrent('s', 1, 'selection', 'second-try'))).toBe(
    'network_outcome_unknown',
  );
  expect(retry.posts).toBe(1);

  const reset = fixture();
  reset.executions = [shellRead];
  reset.runs = [finished];
  const facts = await reset.host.read('s');
  expect(await code(reset.host.maintainCompression(facts.observationId, 'reset'))).toBe(
    'input_busy',
  );
  expect(reset.posts).toBe(0);
});

test('compression requests in another Session remain independent while an original receipt is unknown', async () => {
  const f = fixture();
  let reads = 0;
  let fullReads = 0;
  let contextPages = 0;
  let posts = 0;
  const getView = f.client.getView.bind(f.client);
  const getContext = f.client.getContext.bind(f.client);
  f.client.serverInfo!.capabilities.push('session_state');
  Object.assign(f.client, {
    getContext: async (...input: Parameters<typeof getContext>) => {
      contextPages++;
      return getContext(...input);
    },
    getView: async (...input: Parameters<typeof getView>) => {
      fullReads++;
      return getView(...input);
    },
    getSessionState: async (sessionId: string) => {
      reads++;
      const view = await getView(sessionId);
      return { ...view, session: { ...view.session, id: sessionId, rootSessionId: sessionId } };
    },
    compressContext: async (sessionId: string, input: { commandId: string }): Promise<Command> => {
      posts++;
      if (sessionId === 's') throw new ClientError('network_outcome_unknown');
      return {
        id: input.commandId,
        sessionId,
        originStoreId: 'store',
        kind: 'context.compress',
        status: 'accepted',
        receipt: null,
        cancelRequestedAt: null,
      };
    },
  });
  expect(await code(f.host.compressCurrent('s', 1, 'selection', 'original'))).toBe(
    'network_outcome_unknown',
  );
  f.scope.sessionId = 'other';
  f.scope.selection++;
  expect(await f.host.compressCurrent('other', 2, 'selection', 'unrelated')).toMatchObject({
    id: 'unrelated',
    status: 'accepted',
  });
  expect([posts, f.lookups, reads, fullReads, contextPages]).toEqual([2, 0, 2, 0, 0]);
  expect(f.host.compressionSubmissions.map(({ phase }) => phase)).toEqual(['unknown', 'accepted']);
});

test('Native accepted compression never invents successful Run; original Run facts remain separate', async () => {
  const f = fixture();
  let command!: Command;
  Object.assign(f.client, {
    compressContext: async (_id: string, input: { commandId: string }) =>
      (command = {
        id: input.commandId,
        sessionId: 's',
        originStoreId: 'store',
        kind: 'context.compress',
        status: 'accepted',
        receipt: null,
        cancelRequestedAt: null,
      }),
  });
  const facts = await f.host.read('s');
  await f.host.maintainCompression(facts.observationId, 'compress');
  expect(f.host.compressionSubmissions[0]).toMatchObject({
    phase: 'accepted',
    command: { status: 'accepted' },
  });
  expect(f.host.compressionSubmissions[0]?.run).toBeUndefined();
  Object.assign(f.client, {
    getCommand: async () => ({
      ...command,
      status: 'rejected',
      receipt: { code: 'permission_denied' },
    }),
  });
  await f.host.lookupCompression(command.id);
  expect(f.host.compressionSubmissions[0]?.phase).toBe('failed');
});

test('Native retries a settled manual compression even if its cached Run still looks active', async () => {
  const f = fixture();
  const posts: string[] = [];
  let status: Run['status'] = 'running';
  const original = {
    id: 'first',
    sessionId: 's',
    originStoreId: 'store',
    kind: 'context.compress',
    status: 'applied',
    receipt: { runId: 'run-first' },
    cancelRequestedAt: null,
  } as const;
  Object.assign(f.client, {
    async compressContext(_id: string, input: { commandId: string }) {
      posts.push(input.commandId);
      return input.commandId === 'first'
        ? original
        : { ...original, id: input.commandId, status: 'accepted', receipt: null };
    },
    async getCommand(id: string) {
      expect(id).toBe('first');
      return original;
    },
    async getRun(id: string) {
      expect(id).toBe('run-first');
      return {
        id,
        originStoreId: 'store',
        sessionId: 's',
        originCommandId: 'first',
        isActive: status === 'running',
        status,
      };
    },
  });
  const submit = (id: string) => f.host.compressCurrent('s', 1, 'selection', id);

  await expect(submit('first')).resolves.toEqual(original);
  await expect(submit('during')).resolves.toEqual(original);
  expect(posts).toEqual(['first']);
  status = 'cancelled';
  expect(f.host.compressionSubmissions[0]?.run?.isActive).toBe(true);
  await expect(submit('retry')).resolves.toMatchObject({ id: 'retry', status: 'accepted' });
  expect(posts).toEqual(['first', 'retry']);
  expect(f.host.compressionSubmissions[0]?.run).toMatchObject({
    status: 'cancelled',
    isActive: false,
  });
});

test('Native original compression and reset query exact historical Runs beyond the current View without replay', async () => {
  for (const kind of ['compress', 'reset'] as const) {
    const f = fixture();
    let command!: Command;
    let posts = 0;
    let commandReads = 0;
    let mode: 'correct' | 'id' | 'originStoreId' | 'sessionId' | 'originCommandId' | 'unavailable' =
      'correct';
    const runReads: string[] = [];
    const runId = `historical-${kind}`;
    const accept = async (_sessionId: string, input: { commandId: string }) => {
      posts++;
      command = {
        id: input.commandId,
        sessionId: 's',
        originStoreId: 'store',
        kind: kind === 'compress' ? 'context.compress' : 'context.compression.reset',
        status: 'accepted',
        receipt: null,
        cancelRequestedAt: null,
      };
      return command;
    };
    Object.assign(f.client, {
      compressContext: accept,
      resetCompressionContext: accept,
      getCommand: async (id: string) => {
        commandReads++;
        expect(id).toBe(command.id);
        return { ...command, status: 'applied', receipt: { runId } };
      },
      getRun: async (id: string) => {
        runReads.push(id);
        if (mode === 'unavailable') throw new ClientError('worker_unavailable');
        const run = {
          id: runId,
          sessionId: 's',
          originStoreId: 'store',
          originCommandId: command.id,
          status: kind === 'compress' ? 'completed' : 'failed',
          isActive: false,
        };
        return mode === 'correct' ? run : { ...run, [mode]: 'foreign' };
      },
    });
    try {
      const facts = await f.host.read('s');
      await f.host.maintainCompression(
        facts.observationId,
        kind,
        kind === 'compress' ? '原重点🙂' : undefined,
      );
      const accepted = f.host.compressionSubmissions[0]!;
      expect(accepted.phase).toBe('accepted');
      expect(accepted.run).toBeUndefined();
      expect(runReads).toHaveLength(0);
      // The bounded current View remains empty: the original receipt, not its latest 200 rows, selects the Run.
      expect((await f.client.getView('s')).runs).toHaveLength(0);
      expect(await code(f.host.lookupCompression(command.id))).toBe('success');
      const verified = f.host.compressionSubmissions[0]!;
      expect(verified).toMatchObject({
        phase: 'applied',
        command: { id: command.id, status: 'applied', receipt: { runId } },
        run: {
          id: runId,
          sessionId: 's',
          originStoreId: 'store',
          originCommandId: command.id,
          status: kind === 'compress' ? 'completed' : 'failed',
        },
      });
      expect(runReads).toEqual([runId]);
      for (const changed of [
        'id',
        'originStoreId',
        'sessionId',
        'originCommandId',
        'unavailable',
      ] as const) {
        mode = changed;
        expect(await code(f.host.lookupCompression(command.id))).not.toBe('success');
        expect(f.host.compressionSubmissions[0]).toEqual(verified);
      }
      expect(posts).toBe(1);
      expect(commandReads).toBe(6);
      expect(runReads).toEqual(Array(6).fill(runId));
      expect(f.host.compressionSubmissions).toHaveLength(1);
    } finally {
      f.host.release();
    }
  }
}, 10000);

test('completed compression history does not cap new commands or replay an old command ID', async () => {
  let posts = 0,
    gets = 0;
  const commands = new Map<string, Command>();
  const client = {
    serverInfo: { storeId: 'store' },
    async compressContext(sessionId: string, input: { commandId: string }) {
      posts++;
      const command = {
        id: input.commandId,
        sessionId,
        originStoreId: 'store',
        kind: 'context.compress',
        status: 'applied',
        receipt: null,
      } as Command;
      commands.set(command.id, command);
      return command;
    },
    async getCommand(id: string) {
      gets++;
      return commands.get(id)!;
    },
  } as unknown as AgentClient;
  const host = new NativeCompression(client, () => {});
  const submit = (i: number, session = 'session-' + i, focus = 'original full focus') =>
    host.submit(
      {
        kind: 'compress',
        storeId: 'store',
        sessionId: session,
        rootSessionId: session,
        selectionId: 'selection-' + i,
        compressionId: null,
        focus,
        commandId: 'command-' + i,
      },
      async () => {},
    );
  for (let i = 0; i < 130; i++) expect((await submit(i)).status).toBe('applied');
  expect(host.submissionsFor({ storeId: 'store', sessionId: 'session-129' })).toHaveLength(1);
  expect((await submit(0)).id).toBe('command-0');
  expect(() => submit(0, 'other')).toThrow('compression_intent_already_saved');
  expect((await host.lookup('command-0')).id).toBe('command-0');
  expect(() => submit(0, 'session-0', 'different')).toThrow('compression_intent_already_saved');
  const command = commands.get('command-0')!;
  commands.set('command-0', { ...command, status: 'accepted' });
  await expect(host.lookup('command-0')).rejects.toMatchObject({
    code: 'compression_receipt_mismatch',
  });
  expect((await submit(0)).status).toBe('applied');
  expect([posts, gets]).toEqual([130, 2]);
});
