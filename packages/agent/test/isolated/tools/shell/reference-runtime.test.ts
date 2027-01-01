import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent, type ModelRequest } from '@kite-ai/ai';
import { createRuntime } from '../../../../src';
import type { JobDefinition, JobEvent } from '../../../../src/extensions';
import { openSqliteStore } from '../../../../src/sqlite';
import { createShellExtension } from '../../../../src/tools/shell';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
function calls(...items: [string, Record<string, unknown>][]): ModelEvent[] {
  return [
    ...items.map(([name, input], index) => ({
      type: 'tool_call' as const,
      id: `call-${index}`,
      name,
      arguments: JSON.stringify(input),
    })),
    { ...finish, reason: 'tool_calls' },
  ];
}
function shellHandle(request: ModelRequest): number {
  for (const message of [...request.messages].reverse()) {
    if (message.role !== 'tool') continue;
    try {
      const result = JSON.parse(message.content);
      if (Number.isSafeInteger(result.session_id)) return result.session_id;
    } catch {}
  }
  throw Error('shell_session_missing_from_actual_model_feedback');
}
async function fixture(
  responses: ModelEvent[][],
  startFailure = false,
  gates?: { job: Promise<void>; beforeModel: (index: number) => Promise<void> },
  compactedJob?: Promise<void>,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-shell-reference-')));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'test' });
  const model = createFixedModel(responses);
  let starts = 0,
    cancels = 0,
    probes = 0;
  const job: JobDefinition = {
    id: 'shell.command',
    version: '1',
    description: 'controlled original Job',
    inputSchema: { type: 'object' },
    async start() {
      starts++;
      appendFileSync(join(root, 'effects'), 'start\n');
      return { reference: { original: true } };
    },
    async *observe(): AsyncIterable<JobEvent> {
      if (gates) await gates.job;
      if (compactedJob) {
        yield { type: 'output', stream: 'stdout', content: 'PREFIX-ONCE\n' };
        await compactedJob;
        yield { type: 'output', stream: 'stderr', content: 'AFTER-COMPACT-TAIL\n' };
        yield {
          type: 'terminal',
          supervision: 'ended',
          result: { outcome: 'failed', content: 'fixture_failed', details: { exitCode: 7 } },
        };
        return;
      }
      yield {
        type: 'terminal',
        result: startFailure
          ? {
              outcome: 'outcome_unknown',
              content: 'effect result unavailable after confirmed process exit',
            }
          : { outcome: 'succeeded', content: 'original result' },
        supervision: 'ended',
      };
    },
    async cancel() {
      cancels++;
      return { status: 'already_finished' };
    },
    async dispose() {},
  };
  const runtime = createRuntime({
    store,
    model: {
      async *stream(request, options) {
        const index = model.requests.length;
        if (gates) await gates.beforeModel(index);
        responses[index] = (responses[index] ?? []).map((event) => {
          if (event.type !== 'tool_call') return event;
          const input = JSON.parse(event.arguments);
          if (input.session_id === 'original-shell') input.session_id = shellHandle(request);
          return { ...event, arguments: JSON.stringify(input) };
        });
        yield* model.stream(request, options);
      },
    },
    modelId: 'fixed',
    ...(compactedJob
      ? {
          compressor: {
            id: 'fixture.summary',
            version: '1',
            async prepare() {
              return { instructions: 'Summarize the fixture.', snapshot: {} };
            },
            async validateSummary() {
              return true;
            },
          },
        }
      : {}),
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'test' };
      },
    },
    extensions: [
      createShellExtension({ job }),
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'fixture.read',
            version: '1',
            description: 'independent read',
            inputSchema: { type: 'object' },
            async execute() {
              probes++;
              return { outcome: 'succeeded', content: 'independent read completed' };
            },
          },
        ],
      },
    ],
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  await runtime.createWorkspace({
    id: 'w',
    rootUri: pathToFileURL(root).href,
    name: 'test',
    expectedStoreId,
  });
  await runtime.createSession({
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 'test',
    subjectId: 'owner',
    expectedStoreId,
  });
  const run = async (timeoutMs?: number) => {
    await runtime.submitCommand({
      commandId: 'original',
      sessionId: 's',
      subjectId: 'owner',
      expectedStoreId,
      request: { kind: 'run.start', content: 'inspect the exact original Shell' },
    });
    await runtime.waitForCommand('original', { timeoutMs });
    return runtime.getView('s');
  };
  return {
    root,
    store,
    model,
    runtime,
    run,
    counts: () => ({ starts, cancels, probes }),
    async close() {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('terminal Shell wait ignores output notifications and still returns the original result', async () => {
  const releaseJob = Promise.withResolvers<void>();
  const f = await fixture(
    [calls(['exec_command', { cmd: 'controlled command' }]), [finish]],
    false,
    { job: releaseJob.promise, async beforeModel() {} },
  );
  const run = f.run(15000);
  const getOperation = f.store.getOperation.bind(f.store);
  let reads = 0;
  f.store.getOperation = (request) => {
    if (request.extensionId === 'builtin.shell') reads++;
    return getOperation(request);
  };
  try {
    const deadline = Date.now() + 5000;
    let original: Awaited<ReturnType<typeof f.store.listExecutions>>[number] | undefined;
    while (!original || reads === 0) {
      original = (await f.store.listExecutions('s')).find(
        ({ definitionId, status }) => definitionId === 'shell.command' && status === 'running',
      );
      if (Date.now() >= deadline) throw Error('shell_wait_not_ready');
      await Bun.sleep(10);
    }
    const session = (await f.store.getSession('s'))!;
    const owner = {
      sessionId: session.id,
      instanceId: session.ownerInstanceId!,
      generation: session.ownerGeneration,
    };
    // Let notifications for setup and dispatch settle before measuring output-only wakes.
    await Bun.sleep(120);
    const before = reads;
    const output = 'retained output from the original Job\n';
    for (let index = 0; index < 12; index++) {
      await f.store.appendExecutionOutput({
        expectedStoreId: original.originStoreId,
        owner,
        executionId: original.id,
        stream: 'stdout',
        content: output,
      });
      await Bun.sleep(35);
    }
    expect(reads - before).toBe(0);
    releaseJob.resolve();
    const view = await run;
    expect(
      view.executions.find(({ definitionId }) => definitionId === 'shell.execute')?.result,
    ).toMatchObject({ details: { terminal: true, output: output.repeat(12) } });
    expect(f.counts()).toEqual({ starts: 1, cancels: 0, probes: 0 });
  } finally {
    releaseJob.resolve();
    await run.catch(() => {});
    await f.close();
  }
}, 20000);

for (const [tool, definitionId] of [
  ['poll_command', 'shell.read'],
  ['terminate_session', 'shell.stop'],
] as const)
  test(`${tool} missing reference remains a correctable failure in the actual Loop`, async () => {
    const input = {
      session_id: 998,
    };
    const f = await fixture([
      calls([tool, input], ['fixture.read', {}]),
      [
        { type: 'text_delta', text: 'Reference unavailable; independent inspection completed.' },
        finish,
      ],
    ]);
    try {
      const view = await f.run();
      expect(view.runs[0]!.status).toBe('completed');
      const failed = view.executions.find((e) => e.definitionId === definitionId)!;
      expect(failed.status).toBe('failed');
      expect(failed.result).toMatchObject({
        outcome: 'failed',
        details: { code: 'shell_reference_not_found', shellId: 998 },
      });
      expect(view.executions.find((e) => e.definitionId === 'fixture.read')!.status).toBe(
        'succeeded',
      );
      expect(f.model.requests).toHaveLength(2);
      const feedback = f.model.requests[1]!.messages.find(
        (m) => m.role === 'tool' && m.content.includes('998'),
      )!;
      expect(feedback.content).toContain('did not start or stop');
      expect(feedback.content).toContain('exec_command');
      expect(f.counts()).toEqual({ starts: 0, cancels: 0, probes: 1 });
    } finally {
      await f.close();
    }
  });

test('wrong reference does not alter or restart an existing original Job', async () => {
  const f = await fixture([
    calls(['exec_command', { cmd: 'controlled command' }]),
    calls(['poll_command', { session_id: 997 }], ['terminate_session', { session_id: 997 }]),
    calls(['poll_command', { session_id: 'original-shell' }]),
    [finish],
  ]);
  try {
    const view = await f.run();
    expect(view.runs[0]!.status).toBe('completed');
    const jobs = view.executions.filter((e) => e.kind === 'job');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.status).toBe('succeeded');
    expect(jobs[0]!.result).toMatchObject({ content: 'original result' });
    expect(f.counts()).toEqual({ starts: 1, cancels: 0, probes: 0 });
    expect(readFileSync(join(f.root, 'effects'), 'utf8')).toBe('start\n');
    const read = view.executions.find(
      (execution) => execution.definitionId === 'shell.read' && execution.status === 'succeeded',
    )!;
    const saved = read.result as { details: { ref: { executionId: string; key: string } } };
    expect(saved.details.ref.executionId).toBe(jobs[0]!.id);
    const feedback = f.model.requests
      .at(-1)!
      .messages.find((message) => message.sourceIds?.includes(read.id))!;
    expect(feedback.toolCallId).toBe(read.callId);
    expect(feedback.sourceIds).toEqual([read.id]);
    expect(JSON.parse(feedback.content)).toMatchObject({
      session_id: 1,
      status: 'succeeded',
      terminal: true,
    });
  } finally {
    await f.close();
  }
});

for (const input of [{ background: true }])
  test(`numeric Shell handoff preserves the exact background intent through exit: ${JSON.stringify(input)}`, async () => {
    const reachedHandoff = Promise.withResolvers<void>();
    const releaseModel = Promise.withResolvers<void>();
    const releaseJob = Promise.withResolvers<void>();
    const f = await fixture(
      [
        calls(['exec_command', { cmd: 'controlled command', ...input }]),
        calls(['poll_command', { session_id: 'original-shell' }]),
        [finish],
      ],
      false,
      {
        job: releaseJob.promise,
        async beforeModel(index) {
          if (index === 1) {
            reachedHandoff.resolve();
            await releaseModel.promise;
          }
        },
      },
    );
    const run = f.run(15000);
    try {
      await Promise.race([
        reachedHandoff.promise,
        run.then(() => {
          throw Error('handoff_missing');
        }),
      ]);
      const expectedStoreId = (await f.store.getMetadata()).storeId;
      const scope = { expectedStoreId, rootSessionId: 's', subjectId: 'owner' };
      const first = (await f.store.listBackgroundExecutions({ ...scope, includeSourceTool: true }))
        .items[0]!;
      expect(first.sourceTool).toEqual({
        id: first.execution.parentExecutionId!,
        definitionId: 'shell.execute',
        definitionVersion: '1',
        continued: true,
        ...(input.background === true ? { background: true } : {}),
      });
      const started = await f.store.getExecution(first.execution.parentExecutionId!);
      expect(started?.result).toMatchObject({
        details: { session_id: expect.any(Number), terminal: false },
      });
      expect(['planned', 'dispatching', 'running']).toContain(first.execution.status);
      expect((await f.store.listBackgroundExecutions(scope)).items[0]?.sourceTool).toBeUndefined();
      releaseJob.resolve();
      releaseModel.resolve();
      const view = await run;
      const final = (await f.store.listBackgroundExecutions({ ...scope, includeSourceTool: true }))
        .items[0]!;
      expect(final.execution.id).toBe(first.execution.id);
      expect(final.execution.status).toBe('succeeded');
      expect(final.sourceTool).toEqual(first.sourceTool!);
      expect(
        view.executions.find((entry) => entry.definitionId === 'shell.read')?.result,
      ).toMatchObject({ details: { outputStart: { afterSeq: '0', offset: 0 } } });
      expect(f.counts()).toEqual({ starts: 1, cancels: 0, probes: 0 });
    } finally {
      releaseJob.resolve();
      releaseModel.resolve();
      await f.close();
    }
  }, 20000);

for (const background of [false, true])
  test(`exec_command background=${background} assigns two distinct session IDs`, async () => {
    const f = await fixture([
      calls(
        ['exec_command', { cmd: 'same read', background, description: 'First operation' }],
        ['exec_command', { cmd: 'same read', background, description: 'Second operation' }],
        ['fixture.read', {}],
      ),
      calls(['poll_command', { session_id: 'original-shell' }]),
      [finish],
    ]);
    try {
      const view = await f.run();
      expect(view.runs[0]!.status).toBe('completed');
      const jobs = view.executions.filter((e) => e.kind === 'job');
      expect(jobs).toHaveLength(2);
      expect(new Set(jobs.map((job) => job.id)).size).toBe(2);
      const launches = view.executions.filter((e) => e.definitionId === 'shell.execute');
      expect(launches).toHaveLength(2);
      expect(launches.every((execution) => execution.status === 'succeeded')).toBe(true);
      expect(
        new Set(
          launches.map((execution) => {
            const result = execution.result;
            if (
              !result ||
              typeof result !== 'object' ||
              Array.isArray(result) ||
              typeof result.content !== 'string'
            )
              throw Error('original_shell_result_unavailable');
            const details = result.details as Record<string, unknown>;
            expect(Number.isSafeInteger(details.session_id)).toBe(true);
            expect(details.execution_id).toBe(execution.id);
            return details.session_id;
          }),
        ).size,
      ).toBe(2);
      expect(f.counts()).toEqual({ starts: 2, cancels: 0, probes: 1 });
      const read = view.executions.find((execution) => execution.definitionId === 'shell.read')!;
      expect(read.result).toMatchObject({
        details: { execution: { result: { content: 'original result' } } },
      });
      const feedback = f.model.requests[2]!.messages.find((message) =>
        message.sourceIds?.includes(read.id),
      )!;
      expect(feedback.toolCallId).toBe(read.callId);
      expect(feedback.sourceIds).toEqual([read.id]);
      expect(JSON.parse(feedback.content)).toMatchObject({
        session_id: expect.any(Number),
        status: 'succeeded',
        terminal: true,
      });
      expect(
        (
          await f.store.readExecutionGroupSafety({
            expectedStoreId: (await f.store.getMetadata()).storeId,
            subjectId: 'owner',
            sessionId: 's',
          })
        ).quiescent,
      ).toBe(true);
    } finally {
      await f.close();
    }
  });

test('an attempted Shell with unknown business outcome remains unknown after confirmed cleanup', async () => {
  const f = await fixture([calls(['exec_command', { cmd: 'controlled command' }]), [finish]], true);
  try {
    const view = await f.run();
    expect(view.runs[0]!.status).toBe('completed');
    expect(view.executions.some((e) => e.kind === 'job' && e.status === 'outcome_unknown')).toBe(
      true,
    );
    expect(f.model.requests).toHaveLength(2);
    const originalTool = view.executions.find(
      (execution) => execution.definitionId === 'shell.execute',
    )!;
    const feedback = f.model.requests[1]!.messages.find(
      (message) => message.toolCallId === originalTool.callId,
    )!;
    expect(feedback.sourceIds).toEqual([originalTool.id]);
    expect(feedback.content).toContain('outcome_unknown');
    expect(feedback.content).toContain('do not repeat it');
    expect(f.counts().starts).toBe(1);
    expect(readFileSync(join(f.root, 'effects'), 'utf8')).toBe('start\n');
  } finally {
    await f.close();
  }
});

test('a failure reading local reference storage stays unknown in the actual Runtime', async () => {
  const f = await fixture([calls(['poll_command', { session_id: 999 }]), [finish]]);
  const read = f.store.getExtensionRecord.bind(f.store);
  f.store.getExtensionRecord = async (input) => {
    if (input.extensionId === 'builtin.shell' && input.key === 'shell-session/999')
      throw Error('original_reference_storage_unavailable');
    return read(input);
  };
  try {
    const view = await f.run();
    expect(view.runs[0]!.status).toBe('completed');
    expect(view.executions.find((e) => e.definitionId === 'shell.read')!.status).toBe(
      'outcome_unknown',
    );
    expect(f.model.requests).toHaveLength(2);
    expect(
      f.model.requests[1]!.messages.some((message) =>
        message.content.includes('may have produced effects'),
      ),
    ).toBe(true);
    expect(f.counts()).toEqual({ starts: 0, cancels: 0, probes: 0 });
  } finally {
    f.store.getExtensionRecord = read;
    await f.close();
  }
});

test('a selected background job preserves delivered output and the late exit code after actual compression', async () => {
  const done = Promise.withResolvers<void>();
  const f = await fixture(
    [
      calls(['exec_command', { cmd: 'test delayed exit', background: true }]),
      [finish],
      [{ type: 'text_delta', text: 'Synthetic summary without the original output.' }, finish],
      calls(['poll_command', { session_id: 1, wait_ms: 0 }]),
      [finish],
    ],
    false,
    undefined,
    done.promise,
  );
  try {
    await f.run();
    const initial = f.model.requests[1]!.messages.find((m) => m.role === 'tool')!;
    expect(initial.content).toContain('PREFIX-ONCE');
    // Desktop asks for lightweight state before sending the manual command.
    // It needs only the original dispatch fact, never job input or authorization data.
    const state = await f.runtime.getSessionState('s');
    const active = state.executions.find(
      (e) => e.kind === 'job' && e.definitionId === 'shell.command',
    );
    expect(active).toMatchObject({
      status: 'running',
      runId: null,
      authorization: { dispatched: true },
      cancelRequestedAt: null,
    });
    expect(active?.parentExecutionId).toBe(
      state.executions.find((e) => e.definitionId === 'shell.execute')?.id,
    );
    expect(active?.input).toBeUndefined();
    const base = {
      expectedStoreId: (await f.store.getMetadata()).storeId,
      sessionId: 's',
      subjectId: 'owner',
    };
    await f.runtime.compressContext({
      ...base,
      commandId: 'compact',
      expectedContextSelectionId: (await f.store.getSession('s'))!.contextSelectionId,
    });
    await f.runtime.waitForCommand('compact');
    const selection = await f.store.getSelectedContext({
      expectedStoreId: base.expectedStoreId,
      sessionId: 's',
    });
    expect(selection.compression?.id).toBeTruthy();
    done.resolve();
    const deadline = Date.now() + 4000;
    while (
      !(await f.store.listExecutions('s')).some((e) => e.kind === 'job' && e.status === 'failed')
    ) {
      if (Date.now() > deadline) throw Error('missing terminal');
      await Bun.sleep(10);
    }
    await f.runtime.submitCommand({
      ...base,
      commandId: 'next',
      request: { kind: 'run.start', content: 'read the remaining output' },
    });
    await f.runtime.waitForCommand('next');
    const next = f.model.requests[3]!,
      last = f.model.requests[4]!;
    expect(next.messages.some((m) => m.role === 'tool')).toBe(false);
    const note = next.messages.find((m) => m.role === 'user' && m.content.includes('session_id'));
    const poll = last.messages.find((m) => m.role === 'tool');
    expect({
      note: note?.content,
      output: poll?.content && JSON.parse(poll.content).output,
    }).toMatchObject({
      note: expect.stringContaining('"exit_code":7'),
      output: 'AFTER-COMPACT-TAIL\n',
    });
    expect(note?.content).not.toContain('PREFIX-ONCE');
    expect(f.counts().starts).toBe(1);
  } finally {
    done.resolve();
    await f.close();
  }
}, 20000);
