import { expect, test } from 'bun:test';
import type { JobDefinition, Json, OperationRef, ToolContext } from '@kite-ai/agent/extensions';
import { createShellExtension } from '@kite-ai/agent/shell';
import { AgentError } from '../../../../src/storage/types';

function definition(): JobDefinition {
  return {
    id: 'shell.command',
    version: '1',
    description: 'unused registration fixture',
    inputSchema: { type: 'object' },
    async start() {
      throw new Error('unexpected_start');
    },
    observe() {
      throw new Error('unexpected_observe');
    },
    async cancel() {
      throw new Error('unexpected_cancel');
    },
    async dispose() {
      throw new Error('unexpected_dispose');
    },
  };
}
test('Shell Tool factory is pure and wraps only the selected Job output observer', () => {
  const job = definition();
  const extension = createShellExtension({ job });
  expect(extension.jobs).toHaveLength(1);
  const registered = extension.jobs![0]!;
  expect(registered.observe).not.toBe(job.observe);
  expect({ ...registered, observe: job.observe }).toEqual(job);
  expect(extension.tools?.map((tool) => [tool.id, tool.version])).toEqual([
    ['shell.execute', '1'],
    ['shell.launch', '1'],
    ['shell.read', '1'],
    ['shell.wait', '1'],
    ['shell.stop', '1'],
  ]);
  expect(extension.records?.[0]?.contentType).toBe('application/vnd.kite.shell-reference+json');
});

test('numeric Shell launch and poll use their own default waits and honor zero', async () => {
  const { tools } = createShellExtension({ job: definition() });
  const execute = tools!.find((tool) => tool.id === 'shell.execute')!;
  const poll = tools!.find((tool) => tool.id === 'shell.read')!;
  const ref = {
    originStoreId: 'store',
    sessionId: 's',
    extensionId: 'builtin.shell',
    key: 'original-handle',
    commandId: 'original-operation',
    executionId: 'original-job',
  };
  const execution = { id: ref.executionId, status: 'running' };
  const records = new Map<string, unknown>();
  const waits: number[] = [];
  const context = {
    executionId: 'e6c8e6bf-ccdd-4a0c-b247-d310e837ad78',
    signal: new AbortController().signal,
    async readDecisionToolResults() {
      return [];
    },
    records: {
      async get(key: string) {
        return records.get(key) ?? null;
      },
      async write(record: { key: string }) {
        records.set(record.key, record);
      },
    },
    operations: {
      async ensure() {
        return ref;
      },
      async waitAny(refs: unknown[], options: { timeoutMs: number }) {
        expect(refs).toEqual([ref]);
        waits.push(options.timeoutMs);
        return { reason: 'input', executions: [execution] };
      },
      async wait(original: unknown, options: { timeoutMs: number }) {
        expect(original).toEqual(ref);
        waits.push(options.timeoutMs);
        throw new AgentError('wait_timeout');
      },
      async get(original: unknown) {
        expect(original).toEqual(ref);
        return execution;
      },
      async readOutput() {
        return { items: [], highWaterSeq: '0' };
      },
    },
  } as unknown as ToolContext;
  const command = { key: ref.key, command: 'original command' };
  expect(await execute.execute(command, context)).toMatchObject({
    details: { session_id: 1, terminal: false },
  });
  await poll.execute({ shellId: 1 }, context);
  expect(waits).toEqual([30000, 30000]);
  expect(
    await execute.execute({ ...command, background: true, yield_time_ms: 0 }, context),
  ).toMatchObject({ details: { session_id: 2, terminal: false } });
  await poll.execute({ shellId: 2, yield_time_ms: 0 }, context);
  expect(waits).toEqual([30000, 30000]);
  await execute.execute({ ...command, background: true }, context);
  expect(waits).toEqual([30000, 30000, 1000]);
});

for (const entry of [
  { id: 'shell.execute', background: false },
  { id: 'shell.execute', background: true },
  { id: 'shell.launch', background: false },
])
  test(`${entry.id} background=${entry.background} returns the original Tool UUID separately from its Shell handle and Job`, async () => {
    const extension = createShellExtension({ job: definition() });
    const executionId = 'e6c8e6bf-ccdd-4a0c-b247-d310e837ad78';
    const ref = {
      originStoreId: 'store',
      sessionId: 's',
      extensionId: 'builtin.shell',
      key: 'original-handle',
      commandId: 'original-operation',
      executionId: '0c0c2e7b-59d0-4e77-95a9-a2829b4a4cb8',
    };
    const calls: string[] = [];
    const context = {
      executionId,
      signal: new AbortController().signal,
      records: {
        async get() {
          calls.push('record.get');
          return null;
        },
        async write() {
          calls.push('record.write');
        },
      },
      operations: {
        async ensure() {
          calls.push('ensure');
          return ref;
        },
        async wait() {
          calls.push('wait');
          return {
            id: ref.executionId,
            sessionId: ref.sessionId,
            originStoreId: ref.originStoreId,
            kind: 'job',
            definitionId: 'shell.command',
            status: 'succeeded',
          };
        },
        async readOutput() {
          calls.push('readOutput');
          return { items: [], highWaterSeq: '0', nextAfterSeq: null };
        },
      },
    } as unknown as ToolContext;
    const result = await extension
      .tools!.find((tool) => tool.id === entry.id)!
      .execute(
        {
          key: ref.key,
          command: 'printf original',
          ...(entry.background ? { background: true } : {}),
        },
        context,
      );
    expect(result.details).toMatchObject({ execution_id: executionId, shell_id: ref.key, ref });
    if (entry.id === 'shell.execute' && !entry.background) expect(result.content).toBe('');
    else expect(JSON.parse(result.content).execution_id).toBe(executionId);
    expect(executionId).not.toBe(ref.executionId);
    expect(executionId).not.toBe(ref.key);
    expect(calls).toEqual([
      'ensure',
      'record.get',
      'record.write',
      ...(entry.id === 'shell.execute' && !entry.background ? ['wait', 'readOutput'] : []),
    ]);
  });
test('Shell stop Tool reports only requested cancellation and preserves the exact own-record reference; no stopped claim is synthesized', async () => {
  const extension = createShellExtension({ job: definition() });
  const ref = {
    originStoreId: 'original',
    sessionId: 's',
    extensionId: 'builtin.shell',
    key: 'work',
    commandId: 'operation',
    executionId: 'job',
  };
  const calls: Json[] = [];
  const context = {
    records: {
      async get(key: string) {
        expect(key).toBe('shell/work');
        return {
          contentType: 'application/vnd.kite.shell-reference+json',
          contentVersion: 1,
          value: { ref },
        };
      },
    },
    operations: {
      async cancel(original: unknown, input: unknown) {
        expect(original).toEqual(ref);
        calls.push(input as Json);
      },
      async get(original: unknown) {
        expect(original).toEqual(ref);
        return { id: 'job', status: 'outcome_unknown' };
      },
    },
  } as unknown as ToolContext;
  const result = await extension
    .tools!.find((tool) => tool.id === 'shell.stop')!
    .execute({ shellId: 'work' }, { ...context, executionId: 'cancel-tool' });
  expect(calls).toEqual([{ commandId: 'shell-stop-cancel-tool' }]);
  expect(result.details).toMatchObject({
    cancelRequested: true,
    ref,
    execution: { status: 'outcome_unknown' },
  });
  expect(result.content).not.toContain('stopped');
});

test('non-JSON foreground feedback retains its original warning and both exact identities', async () => {
  const extension = createShellExtension({ job: definition() });
  const executionId = '9f42221e-a025-47df-a634-f3aa8ce060d6';
  const signal = AbortSignal.abort();
  const context = {
    executionId,
    signal,
    records: {
      async get() {
        return null;
      },
      async write() {},
    },
    operations: {
      async ensure() {
        return { key: 'original-handle', executionId: 'original-job' };
      },
      async get() {
        throw Error('original_stop_unconfirmed');
      },
    },
  } as unknown as ToolContext;
  const result = await extension
    .tools!.find((tool) => tool.id === 'shell.execute')!
    .execute({ key: 'original-handle', command: 'printf original' }, context);
  const prefix =
    'Stopping the command could not be confirmed. It may still be running or have produced effects. Use its original shell_id to check its state; do not restart it.';
  expect(result.outcome).toBe('outcome_unknown');
  expect(result.content.startsWith(`${prefix}\nShell handle: `)).toBe(true);
  expect(JSON.parse(result.content.slice(`${prefix}\nShell handle: `.length))).toEqual({
    execution_id: executionId,
    shell_id: 'original-handle',
  });
});

for (const id of ['shell.read', 'shell.wait', 'shell.stop'])
  test(`${id} rejects missing or mismatched local references before accessing any operation`, async () => {
    const extension = createShellExtension({ job: definition() });
    for (const record of [
      null,
      { contentType: 'wrong', contentVersion: 1 },
      { contentType: 'application/vnd.kite.shell-reference+json', contentVersion: 2 },
    ]) {
      const context = {
        records: {
          async get() {
            return record;
          },
        },
        operations: new Proxy(
          {},
          {
            get() {
              throw Error('operation_must_not_be_accessed');
            },
          },
        ),
      } as unknown as ToolContext;
      const result = await extension
        .tools!.find((tool) => tool.id === id)!
        .execute({ shellId: 'missing', commandId: 'stop' }, context);
      expect(result.outcome).toBe('failed');
      expect(result.details).toEqual({ code: 'shell_reference_not_found', shellId: 'missing' });
    }
  });

test('local reference storage failures and unverifiable original operations are not converted into missing references', async () => {
  const extension = createShellExtension({ job: definition() });
  const storageFailure = Error('storage_unavailable');
  for (const id of ['shell.read', 'shell.wait', 'shell.stop']) {
    const context = {
      records: {
        async get() {
          throw storageFailure;
        },
      },
    } as unknown as ToolContext;
    await expect(
      extension
        .tools!.find((tool) => tool.id === id)!
        .execute({ shellId: 'original', commandId: 'stop' }, context),
    ).rejects.toBe(storageFailure);
  }
  const context = {
    records: {
      async get() {
        return {
          contentType: 'application/vnd.kite.shell-reference+json',
          contentVersion: 1,
          value: { ref: { executionId: 'original' } },
        };
      },
    },
    operations: {
      async get() {
        return null;
      },
    },
  } as unknown as ToolContext;
  await expect(
    extension
      .tools!.find((tool) => tool.id === 'shell.read')!
      .execute({ shellId: 'original' }, context),
  ).rejects.toThrow('shell_unverifiable');
});

for (const id of ['shell.execute', 'shell.launch'])
  test(`legacy ${id} input keeps its original Job request and reference readable`, async () => {
    const extension = createShellExtension({
      job: definition(),
      permissionsSchema: {
        type: 'object',
        properties: {
          filesystem: { enum: ['workspace_write', 'full_access'] },
          network: { enum: ['none', 'internet'] },
        },
        required: ['filesystem', 'network'],
        additionalProperties: false,
      },
    });
    const ref = {
      originStoreId: 'original-store',
      sessionId: 's',
      extensionId: 'builtin.shell',
      key: 'historical-shell',
      commandId: 'historical-operation',
      executionId: 'historical-job',
    };
    const execution = {
      id: ref.executionId,
      originStoreId: ref.originStoreId,
      sessionId: ref.sessionId,
      kind: 'job',
      definitionId: 'shell.command',
      status: 'succeeded',
      result: { outcome: 'succeeded', content: 'original terminal result' },
    };
    const records = new Map<string, unknown>();
    const ensured: unknown[] = [];
    const context = {
      executionId: 'historical-tool',
      signal: new AbortController().signal,
      records: {
        async get(key: string) {
          return records.get(key) ?? null;
        },
        async write(record: { key: string }) {
          records.set(record.key, record);
        },
      },
      operations: {
        async ensure(request: unknown) {
          ensured.push(request);
          return ref;
        },
        async get(original: unknown) {
          expect(original).toEqual(ref);
          return execution;
        },
        async wait(original: unknown) {
          expect(original).toEqual(ref);
          return execution;
        },
        async readOutput(original: unknown) {
          expect(original).toEqual(ref);
          return { items: [], highWaterSeq: '0', nextAfterSeq: null };
        },
      },
    } as unknown as ToolContext;
    const result = await extension
      .tools!.find((tool) => tool.id === id)!
      .execute(
        {
          key: ref.key,
          command: 'original command',
          permissions: { filesystem: 'full_access', network: 'none' },
          cancellation: 'detached',
          ...(id === 'shell.execute' ? { timeoutMs: 100 } : {}),
        },
        context,
      );
    expect(result.outcome).toBe('succeeded');
    expect(ensured).toEqual([
      {
        key: ref.key,
        cancellation: 'detached',
        request: {
          kind: 'job',
          definitionId: 'shell.command',
          definitionVersion: '1',
          input: {
            command: 'original command',
            permissions: { filesystem: 'full_access', network: 'none' },
          },
        },
      },
    ]);
    expect(records.get(`shell/${ref.key}`)).toMatchObject({
      contentType: 'application/vnd.kite.shell-reference+json',
      contentVersion: 1,
      value: { ref },
    });
    const reread = await extension
      .tools!.find((tool) => tool.id === 'shell.read')!
      .execute({ shellId: ref.key }, context);
    expect(reread).toMatchObject({
      outcome: 'succeeded',
      details: { ref, execution: { id: ref.executionId, status: 'succeeded' } },
    });
    expect(ensured).toHaveLength(1);
  });

for (const id of ['shell.execute', 'shell.launch'])
  test(`legacy ${id} key conflicts remain known failures without rewriting original references`, async () => {
    const extension = createShellExtension({ job: definition() });
    let ensures = 0;
    const context = {
      operations: {
        async ensure() {
          ensures++;
          throw new AgentError('operation_conflict');
        },
      },
      records: new Proxy(
        {},
        {
          get() {
            throw Error('must_not_rewrite_original_reference');
          },
        },
      ),
    } as unknown as ToolContext;
    const result = await extension
      .tools!.find((tool) => tool.id === id)!
      .execute(
        {
          key: 'original-shell',
          command: 'different command',
        },
        context,
      );
    expect(ensures).toBe(1);
    expect(result).toMatchObject({
      outcome: 'failed',
      details: { code: 'operation_conflict', shellId: 'original-shell' },
    });
    expect(result.content).toContain('did not start a new command');
    expect(result.content).toContain('Do not restart an unknown or completed command');
  });

test('Shell entries reject invalid arguments before ensure or reference writes', async () => {
  const extension = createShellExtension({
    job: definition(),
    permissionsSchema: { type: 'object' },
  });
  const context = {
    executionId: 'original-tool',
    operations: new Proxy(
      {},
      {
        get() {
          throw Error('must_not_ensure');
        },
      },
    ),
    records: new Proxy(
      {},
      {
        get() {
          throw Error('must_not_write_reference');
        },
      },
    ),
  } as unknown as ToolContext;
  const invalidInputs: Record<string, Json>[] = [
    { background: true, timeoutMs: 1 },
    { background: true, execution_timeout_ms: 1 },
    { timeoutMs: 1, execution_timeout_ms: 1 },
    { filesystem: 'full_access', permissions: { filesystem: 'full_access', network: 'none' } },
    { network: 'internet', permissions: { filesystem: 'workspace_write', network: 'internet' } },
    { execution_timeout_ms: 3600001 },
  ];
  for (const input of invalidInputs) {
    const result = await extension
      .tools!.find((tool) => tool.id === 'shell.execute')!
      .execute(
        {
          command: 'must not execute',
          ...input,
        },
        context,
      );
    expect(result).toMatchObject({
      outcome: 'failed',
      details: { code: 'invalid_shell_arguments' },
    });
    expect(result.content).toContain('Check the command and its arguments.');
  }
  const launch = extension.tools!.find((tool) => tool.id === 'shell.launch')!;
  const invalid = await launch.execute(
    { key: 'unused', command: 'must not execute', execution_timeout_ms: 1 },
    context,
  );
  expect(invalid).toMatchObject({
    outcome: 'failed',
    details: { code: 'invalid_shell_arguments' },
  });
  expect(invalid.content).toContain('Do not combine background:true');
  await expect(launch.execute({ key: 'unused', command: '' }, context)).rejects.toMatchObject({
    code: 'invalid_shell_arguments',
  });
});

test('the unified execute wrapper preserves an unconfirmed cancellation reason and its actual Shell handle', async () => {
  const job = definition();
  let started = 0;
  const extension = createShellExtension({
    job: {
      ...job,
      async start(...args) {
        started++;
        return job.start(...args);
      },
    },
  });
  const controller = new AbortController();
  let ensured = 0;
  let original: OperationRef | undefined;
  const context = {
    executionId: 'original-persisted-tool',
    signal: controller.signal,
    records: {
      async get() {
        return null;
      },
      async write() {},
    },
    operations: {
      async ensure(input: { key: string }) {
        ensured++;
        original = {
          originStoreId: 'store',
          sessionId: 's',
          extensionId: 'builtin.shell',
          commandId: 'original-operation',
          executionId: 'original-job',
          key: input.key,
        };
        return original;
      },
      async wait(ref: OperationRef) {
        expect(ref).toEqual(original!);
        controller.abort(Error('cancel_requested'));
        throw controller.signal.reason;
      },
      async get(ref: OperationRef) {
        expect(ref).toEqual(original!);
        throw Error('stop_receipt_unavailable');
      },
      async cancel() {
        throw Error('must_not_request_a_second_cancellation');
      },
    },
  } as unknown as ToolContext;
  const result = await extension
    .tools!.find((tool) => tool.id === 'shell.execute')!
    .execute({ command: 'original command' }, context);
  expect(ensured).toBe(1);
  expect(result.outcome).toBe('outcome_unknown');
  expect(result.content).toContain('Stopping the command could not be confirmed');
  expect(result.content).toContain(original!.key);
  expect(result.details).toMatchObject({
    code: 'shell_cancellation_unconfirmed',
    ref: original!,
    shell_id: original!.key,
    cancellationObserved: false,
  });
  expect(started).toBe(0);
});

for (const state of [
  'cancelled',
  'succeeded',
  'failed',
  'unconfirmed',
  'foreign',
  'detached',
] as const)
  test(`model Shell settles ${state} on the original Job after the waiting tool is interrupted`, async () => {
    const execute = createShellExtension({ job: definition() }).tools!.find(
      (tool) => tool.id === 'shell.execute',
    )!;
    const ref: OperationRef = {
      originStoreId: 'store',
      sessionId: 's',
      extensionId: 'builtin.shell',
      key: 'owned-shell',
      commandId: 'owning-operation',
      executionId: 'original-job',
    };
    const executionId = 'e6c8e6bf-ccdd-4a0c-b247-d310e837ad78';
    const controller = new AbortController();
    const records = new Map<string, unknown>();
    let admitted = 0;
    let reads = 0;
    let stops = 0;
    const context = {
      executionId,
      signal: controller.signal,
      async readDecisionToolResults() {
        return [];
      },
      records: {
        get: (key: string) => records.get(key) ?? null,
        write: (entry: { key: string }) => records.set(entry.key, entry),
      },
      operations: {
        async ensure() {
          admitted++;
          return ref;
        },
        async waitAny(originals: OperationRef[]) {
          expect(originals).toEqual([ref]);
          controller.abort(new AgentError('cancel_requested'));
          throw controller.signal.reason;
        },
        async get(original: OperationRef) {
          expect(original).toEqual(ref);
          reads++;
          if (state === 'unconfirmed') throw new AgentError('operation_not_found');
          const status = reads === 1 ? 'running' : state;
          return {
            id: state === 'foreign' ? 'another-job' : ref.executionId,
            sessionId: ref.sessionId,
            originStoreId: ref.originStoreId,
            definitionId: 'shell.command',
            kind: 'job',
            status,
            result:
              status === 'running'
                ? null
                : {
                    outcome: status,
                    content: 'original Shell receipt',
                    details: {
                      exitCode: status === 'succeeded' ? 0 : status === 'failed' ? 7 : 130,
                    },
                  },
          };
        },
        async readOutput(original: OperationRef) {
          expect(original).toEqual(ref);
          return {
            highWaterSeq: '2',
            items: [
              {
                executionId: ref.executionId,
                seq: '1',
                throughSeq: '1',
                droppedBytes: '0',
                stream: 'stdout',
                content: 'before-stop\n',
              },
              {
                executionId: ref.executionId,
                seq: '2',
                throughSeq: '2',
                droppedBytes: '0',
                stream: 'stderr',
                content: 'diagnostic\n',
              },
            ],
          };
        },
        async cancel() {
          stops++;
          throw Error('must_not_issue_a_second_stop');
        },
      },
    } as unknown as ToolContext;
    const result = await execute.execute(
      {
        key: ref.key,
        command: 'original command',
        ...(state === 'detached' ? { cancellation: 'detached' as const } : {}),
      },
      context,
    );
    expect(admitted).toBe(1);
    expect(reads).toBeGreaterThan(0);
    expect(stops).toBe(0);
    if (state === 'detached') {
      expect(reads).toBe(1);
      expect(result).toMatchObject({
        outcome: 'succeeded',
        details: {
          ref,
          status: 'running',
          terminal: false,
          session_id: 1,
          execution_id: executionId,
        },
      });
    } else if (state === 'unconfirmed' || state === 'foreign') {
      expect(result).toMatchObject({
        outcome: 'outcome_unknown',
        details: {
          ref,
          code: 'shell_cancellation_unconfirmed',
          session_id: 1,
          execution_id: executionId,
        },
      });
    } else {
      expect(result).toMatchObject({
        outcome: state,
        details: {
          ref,
          execution_id: executionId,
          session_id: 1,
          terminal: true,
          status: state,
          stdout: 'before-stop\n',
          stderr: 'diagnostic\n',
          ...(state === 'succeeded'
            ? { exit_code: 0 }
            : state === 'failed'
              ? { exit_code: 7 }
              : {}),
        },
      });
    }
  });
