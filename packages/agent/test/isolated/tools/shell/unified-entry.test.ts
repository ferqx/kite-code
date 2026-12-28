import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createFixedModel,
  type ModelAdapter,
  type ModelEvent,
  type ModelRequest,
} from '@kite-ai/ai';
import { historicalShellTool } from '../../../../../../tests/fixtures/historical-shell-tool';
import { createRuntime } from '../../../../src';
import { createArtifactStore } from '../../../../src/artifacts';
import type { JobDefinition, JobEvent, Json, ToolContext } from '../../../../src/extensions';
import { createModelToolSurface } from '../../../../src/model-tools';
import type { AgentRuntime } from '../../../../src/runtime/core';
import {
  applyToolHistory,
  type OptimizationTool,
  optimizeToolHistory,
} from '../../../../src/runtime/tool-history-optimization';
import { openSqliteStore } from '../../../../src/sqlite';
import type { ToolCall } from '../../../../src/storage/types';
import { createShellExtension } from '../../../../src/tools/shell';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const permissionsSchema = {
  type: 'object',
  properties: {
    filesystem: { enum: ['workspace_write', 'full_access'] },
    network: { enum: ['none', 'internet'] },
  },
  required: ['filesystem', 'network'],
  additionalProperties: false,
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
function shellReceipt(request: ModelRequest) {
  const message = request.messages.filter((m) => m.role === 'tool').at(-1)!;
  return JSON.parse(message.content) as { session_id: number; output: string; has_more: boolean };
}
async function until<T>(
  read: () => Promise<T>,
  matches: (value: T) => boolean,
  timeoutMs = 5000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (matches(value)) return value;
    if (Date.now() > deadline) throw Error('unified_shell_fixture_deadline');
    await Bun.sleep(5);
  }
}
async function fixture(
  responses: ModelEvent[][],
  hold = false,
  reenter = false,
  output: readonly JobEvent[] | AsyncIterable<JobEvent> = [
    { type: 'output', stream: 'stdout', content: 'original durable output\n' },
  ],
  contextWindowTokens?: number,
  terminal?: { details: Json; outcome: 'succeeded' | 'failed'; confinement?: Json },
  observePoll?: (executionReads: readonly string[]) => void,
  historicalBudget = false,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-shell-unified-')));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'test' });
  const requests: ModelRequest[] = [];
  const model: ModelAdapter & { requests: ModelRequest[] } = {
    requests,
    async *stream(request, { signal }) {
      signal.throwIfAborted();
      const events = responses[requests.length];
      requests.push(structuredClone(request));
      if (!events) throw Error('unified_shell_model_responses_exhausted');
      for (const original of events) {
        signal.throwIfAborted();
        const event = structuredClone(original);
        if (event.type === 'tool_call') {
          const input = JSON.parse(event.arguments);
          if (input.session_id === 'original') input.session_id = shellReceipt(request).session_id;
          yield { ...event, arguments: JSON.stringify(input) };
        } else {
          yield event;
        }
      }
    },
  };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const signals = new WeakMap<object, AbortSignal>();
  const inputs: Json[] = [];
  const started: string[] = [];
  const cancelled: string[] = [];
  let probes = 0;
  let approveJob = false;
  const job: JobDefinition = {
    id: 'shell.command',
    version: '1',
    description: 'Controlled original Shell effect',
    resources: { slot: 'process' },
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' }, permissions: permissionsSchema },
      required: ['command'],
      additionalProperties: false,
    },
    async start(input, context) {
      inputs.push(input);
      started.push(context.executionId);
      appendFileSync(join(root, 'effects'), `${context.executionId}\n`);
      const handle = {
        reference: {
          executionId: context.executionId,
          ...(terminal?.confinement ? { confinement: terminal.confinement } : {}),
        },
      };
      signals.set(handle, context.signal);
      return handle;
    },
    async *observe(handle): AsyncIterable<JobEvent> {
      yield* output;
      if (hold) await gate;
      const cancelled = signals.get(handle)!.aborted;
      const details = terminal?.details ?? (cancelled ? undefined : { exitCode: 0 });
      yield {
        type: 'terminal',
        supervision: 'ended',
        result: {
          outcome: cancelled ? 'cancelled' : (terminal?.outcome ?? 'succeeded'),
          content: 'original Shell ended',
          ...(details ? { details } : {}),
        },
      };
    },
    async cancel(handle) {
      cancelled.push(String((handle.reference as Record<string, Json>).executionId));
      release();
      return { status: 'stopped' };
    },
    async dispose() {},
  };
  const registered = createShellExtension({ job, permissionsSchema });
  const extension = {
    ...registered,
    tools: registered.tools!.map((tool) => {
      if (historicalBudget && tool.id === 'shell.execute') return historicalShellTool(tool);
      if (reenter && tool.id === 'shell.execute')
        return {
          ...tool,
          async execute(input: Json, context: ToolContext) {
            await tool.execute(input, context);
            return tool.execute(
              { ...(input as Record<string, Json>), description: 'Updated display only' },
              context,
            );
          },
        };
      if (observePoll && tool.id === 'shell.read')
        return {
          ...tool,
          async execute(input: Json, context: ToolContext) {
            const getExecution = store.getExecution;
            const reads: string[] = [];
            store.getExecution = (id) => {
              reads.push(id);
              return getExecution.call(store, id);
            };
            try {
              return await tool.execute(input, context);
            } finally {
              store.getExecution = getExecution;
              observePoll(reads);
            }
          },
        };
      return tool;
    }),
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({
      profile: { dataRoot: join(root, 'data'), profile: 'test' },
      store,
    }),
    model,
    modelId: 'fixed',
    ...(contextWindowTokens === undefined
      ? {}
      : {
          async resolveRunConfiguration() {
            return {
              model,
              modelId: 'fixed',
              snapshot: {
                configuration: {
                  models: [
                    {
                      id: 'fixed',
                      modelCapabilities: { contextWindowTokens, maxOutputTokens: 512 },
                    },
                  ],
                },
              },
            };
          },
        }),
    permissions: {
      async authorize(request) {
        if (approveJob && request.kind === 'job') {
          // Exercise approval arriving after the launch observer subscribes.
          await Bun.sleep(80);
          return {
            allowed: false,
            revision: 'fixture-job-approval',
            approval: { request: { reason: 'fixture' } },
          };
        }
        return { allowed: true, revision: 'fixture-allow' };
      },
    },
    extensions: [
      extension,
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'fixture.probe',
            version: '1',
            description: 'Independent ordinary operation',
            inputSchema: { type: 'object' },
            async execute() {
              probes++;
              return { outcome: 'succeeded', content: 'independent probe completed' };
            },
          },
          {
            id: 'fixture.block',
            version: '1',
            description: 'Hold the parent until its actual cancellation',
            inputSchema: { type: 'object' },
            async execute(_input, context) {
              await new Promise<void>((resolve) => {
                if (context.signal.aborted) resolve();
                else context.signal.addEventListener('abort', () => resolve(), { once: true });
              });
              context.signal.throwIfAborted();
              return { outcome: 'succeeded', content: 'unreachable' };
            },
          },
        ],
      },
    ],
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: pathToFileURL(root).href,
    name: 'test',
  });
  await runtime.createSession({
    expectedStoreId,
    subjectId: 'owner',
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 'test',
  });
  return {
    root,
    store,
    model,
    runtime,
    expectedStoreId,
    extension,
    job,
    inputs,
    started,
    cancelled,
    probes: () => probes,
    requireJobApproval() {
      approveJob = true;
    },
    async run() {
      await runtime.submitCommand({
        expectedStoreId,
        subjectId: 'owner',
        commandId: 'work',
        sessionId: 's',
        request: { kind: 'run.start', content: 'Execute the exact owned Shell operation.' },
      });
      await runtime.waitForCommand('work');
      return runtime.getView('s');
    },
    async close() {
      release();
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function pendingJobApproval(f: Awaited<ReturnType<typeof fixture>>) {
  const card = await until(
    async () =>
      (
        await f.runtime.listInteractions({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          state: 'pending',
        })
      ).interactions[0],
    Boolean,
  );
  return {
    executionId: card!.executionId,
    answer: (decision: 'approve' | 'deny') =>
      f.runtime.answerInteraction({
        expectedStoreId: f.expectedStoreId,
        commandId: 'answer',
        presentationSessionId: card!.presentationSessionId,
        interactionId: card!.id,
        expectedRevision: card!.revision,
        subjectId: 'owner',
        answer:
          decision === 'deny'
            ? { kind: 'approval', decision }
            : { kind: 'approval', decision, optionId: 'once' },
      }),
  };
}

for (const background of [false, true])
  for (const answer of ['approve', 'deny', 'cancel'] as const)
    test(`a pending Shell Job approval does not consume the ${background ? 'background' : 'foreground'} launch wait before ${answer}`, async () => {
      const f = await fixture([
        calls(['exec_command', { cmd: 'printf original', background }]),
        [finish],
      ]);
      f.requireJobApproval();
      try {
        const work = f.run();
        void work.catch(() => {});
        const card = await pendingJobApproval(f);
        await Bun.sleep(650);
        const rows = await f.store.listExecutions('s');
        const parent = rows.find((row) => row.definitionId === 'shell.execute')!;
        expect(rows.find((row) => row.id === card.executionId)?.status).toBe('planned');
        expect(f.started).toEqual([]);
        expect(parent.result).toBeNull();
        expect(f.model.requests).toHaveLength(1);
        if (answer === 'cancel') {
          await f.runtime.cancelRun({
            expectedStoreId: f.expectedStoreId,
            subjectId: 'owner',
            sessionId: 's',
            commandId: 'cancel',
            runId: parent.runId!,
          });
        } else {
          await card.answer(answer);
        }
        await work;
        expect(f.started).toEqual(answer === 'approve' ? [card.executionId] : []);
        if (answer !== 'cancel') {
          expect((await f.store.getExecution(parent.id))?.result).toMatchObject({
            details: { terminal: true, status: answer === 'approve' ? 'succeeded' : 'failed' },
          });
          expect(f.model.requests).toHaveLength(2);
        }
      } finally {
        await f.close();
      }
    }, 15000);

test('a short approval and a short command each fit the background observation window even when their sum exceeds it', async () => {
  async function* output(): AsyncIterable<JobEvent> {
    await Bun.sleep(600);
    yield { type: 'output', stream: 'stdout', content: 'after approval' };
  }
  const f = await fixture(
    [calls(['exec_command', { cmd: 'printf original', background: true }]), [finish]],
    false,
    false,
    output(),
  );
  f.requireJobApproval();
  try {
    const work = f.run();
    void work.catch(() => {});
    const card = await pendingJobApproval(f);
    await Bun.sleep(600);
    expect(f.started).toEqual([]);
    await card.answer('approve');
    await work;
    expect(f.started).toEqual([card.executionId]);
    const tool = (await f.store.listExecutions('s')).find(
      (row) => row.definitionId === 'shell.execute',
    );
    expect(tool?.result).toMatchObject({
      details: { terminal: true, status: 'succeeded', output: 'after approval' },
    });
  } finally {
    await f.close();
  }
}, 15000);

test('an authorized fifth Shell Job starts while the four earlier background jobs are still live', async () => {
  const f = await fixture(
    [
      ...Array.from({ length: 5 }, (_, i) =>
        calls(['exec_command', { cmd: `hold ${i}`, background: true }]),
      ),
      [finish],
    ],
    true,
  );
  try {
    const work = f.run();
    void work.catch(() => {});
    const tools = await until(
      async () =>
        (await f.store.listExecutions('s')).filter((row) => row.definitionId === 'shell.execute'),
      (rows) => rows.length === 5 && rows.every((row) => row.status === 'succeeded'),
      10000, // Five sequential background launches can each observe for one second.
    );
    expect(f.started).toHaveLength(5);
    expect(tools[4]?.result).toMatchObject({ details: { status: 'running', terminal: false } });
    await work;
  } finally {
    await f.close();
  }
}, 15000);

test('poll_command resumes the most recent sealed output cursor without reading older tool receipts', async () => {
  const priorCallCount = 16;
  let pollReads: readonly string[] = [];
  const f = await fixture(
    [
      calls(
        ...Array.from({ length: priorCallCount }, (): [string, Record<string, unknown>] => [
          'fixture.probe',
          {},
        ]),
      ),
      calls(['exec_command', { cmd: 'printf original' }]),
      calls(['poll_command', { session_id: 1, wait_ms: 0 }]),
      [finish],
    ],
    false,
    false,
    undefined,
    undefined,
    undefined,
    (reads) => (pollReads = reads),
  );
  try {
    await f.run();
    const executions = await f.store.listExecutions('s');
    const priorIds = new Set(
      executions.filter(({ definitionId }) => definitionId === 'fixture.probe').map(({ id }) => id),
    );
    expect(priorIds.size).toBe(priorCallCount);
    expect(f.started).toHaveLength(1);
    const launch = executions.find(({ definitionId }) => definitionId === 'shell.execute')!;
    const poll = executions.find(({ definitionId }) => definitionId === 'shell.read')!;
    expect(launch.result).toMatchObject({
      details: { session_id: 1, terminal: true, output: 'original durable output\n' },
    });
    expect(poll.result).toMatchObject({
      details: { session_id: 1, terminal: true, output: '', has_more: false },
    });
    expect(pollReads).toContain(launch.id);
    expect(pollReads.filter((id) => priorIds.has(id)).length).toBe(0);
  } finally {
    await f.close();
  }
}, 15000);

test('poll_command batches ordinary output until its deadline and drains reported backlog immediately', async () => {
  const firstOutput = Promise.withResolvers<void>();
  const laterOutput = Promise.withResolvers<void>();
  async function* output(): AsyncIterable<JobEvent> {
    await firstOutput.promise;
    yield { type: 'output', stream: 'stdout', content: 'http://127.0.0.1:6170/\n' };
    await laterOutput.promise;
    yield { type: 'output', stream: 'stderr', content: 'next 🪁\n' };
  }
  const f = await fixture(
    [
      calls(['exec_command', { cmd: 'serve workspace', background: true }]),
      calls(['poll_command', { session_id: 1, wait_ms: 600 }]),
      calls(['poll_command', { session_id: 1, wait_ms: 100 }]),
      calls(['poll_command', { session_id: 1, wait_ms: 400, max_output_tokens: 1 }]),
      calls(['poll_command', { session_id: 1, wait_ms: 30000 }]),
      calls(['terminate_session', { session_id: 1 }]),
      calls(['poll_command', { session_id: 1, wait_ms: 30000 }]),
      [finish],
    ],
    true,
    false,
    output(),
  );
  const polls = async () =>
    (await f.store.listExecutions('s')).filter(({ definitionId }) => definitionId === 'shell.read');
  const feedback = (index: number) =>
    until(polls, (rows) => rows[index]?.status === 'succeeded').then((rows) => rows[index]!);
  const pendingPoll = (index: number) =>
    until(polls, (rows) => ['dispatching', 'running'].includes(rows[index]?.status ?? ''));
  const run = f.run();
  void run.catch(() => undefined);
  try {
    await pendingPoll(0);
    const running = await until(
      async () => (await f.store.listExecutions('s')).find(({ kind }) => kind === 'job'),
      (job) => job?.status === 'running',
    );
    const start = Date.now();
    firstOutput.resolve();
    await until(
      () => f.store.listExecutionOutput({ executionId: running!.id }),
      ({ items }) => items.some(({ content }) => content === 'http://127.0.0.1:6170/\n'),
    );
    expect((await feedback(0)).result).toMatchObject({
      details: {
        session_id: 1,
        output: 'http://127.0.0.1:6170/\n',
        status: 'running',
        terminal: false,
        has_more: false,
        outputPosition: { afterSeq: '1', offset: 0 },
      },
    });
    expect(Date.now() - start).toBeGreaterThanOrEqual(350);
    const quiet = await feedback(1);
    expect(quiet.result).toMatchObject({
      details: {
        output: '',
        status: 'running',
        terminal: false,
        has_more: false,
        outputStart: { afterSeq: '1', offset: 0 },
        outputPosition: { afterSeq: '1', offset: 0 },
      },
    });
    await pendingPoll(2);
    laterOutput.resolve();
    expect((await feedback(2)).result).toMatchObject({
      details: {
        output: 'next',
        status: 'running',
        terminal: false,
        has_more: true,
        outputPosition: { afterSeq: '1', offset: 4 },
      },
    });
    expect((await feedback(3)).result).toMatchObject({
      details: {
        output: ' 🪁\n',
        status: 'running',
        terminal: false,
        has_more: false,
        outputPosition: { afterSeq: '2', offset: 0 },
      },
    });
    expect((await feedback(4)).result).toMatchObject({
      details: { output: '', status: 'cancelled', has_more: false, terminal: true },
    });
    const view = await run;
    const original = view.executions.find(({ kind }) => kind === 'job')!;
    expect(original.status).toBe('cancelled');
    expect(f.started).toEqual([original.id]);
    expect(f.cancelled).toEqual([original.id]);
    const quietFeedback = f.model.requests[3]!.messages.find((message) =>
      message.sourceIds?.includes(quiet.id),
    )!;
    expect(JSON.parse(quietFeedback.content).guidance).toContain('No new output');
    expect(
      (await f.store.listExecutionOutput({ executionId: original.id })).items.map(
        ({ content }) => content,
      ),
    ).toEqual(['http://127.0.0.1:6170/\n', 'next 🪁\n']);
  } finally {
    firstOutput.resolve();
    laterOutput.resolve();
    await f.close();
    await run.catch(() => undefined);
  }
}, 15000);

test('confirmed Windows Shell cleanup presents the actual scope and recovery without changing the original receipt', async () => {
  for (const cleanupConfirmed of [false, true]) {
    const details = {
      exitCode: 1,
      cleanupConfirmed,
      processTreeStopped: true,
    };
    const f = await fixture(
      [calls(['exec_command', { cmd: 'start and use a local helper' }]), [finish]],
      false,
      false,
      undefined,
      undefined,
      {
        details,
        outcome: 'failed',
        confinement: {
          backend: 'windows-restricted-token-job',
          filesystem: 'workspace_write',
          network: 'none',
        },
      },
    );
    try {
      await f.run();
      const feedback = f.model.requests[1]!.messages.find((message) => message.role === 'tool')!;
      const presented = JSON.parse(feedback.content);
      expect(presented).toMatchObject({
        terminal: true,
        status: 'failed',
        exit_code: 1,
        output: 'original durable output\n',
      });
      expect(presented.guidance).toContain('filesystem:"workspace_write" and network:"none"');
      expect(presented.guidance.includes('kite get')).toBe(cleanupConfirmed);
      expect(presented.guidance).not.toContain('Request filesystem:');
      if (cleanupConfirmed) {
        expect(presented.guidance).toContain('if the diagnostics confirm');
        expect(presented.guidance).toContain('including localhost');
      }
      expect(f.started).toHaveLength(1);
      const executions = await f.store.listExecutions('s');
      const original = executions.find((execution) => execution.definitionId === 'shell.command')!;
      expect(original.result).toMatchObject({ details });
      expect(JSON.stringify(original.result)).not.toContain('explicitly requesting filesystem');
      const starter = executions.find((execution) => execution.definitionId === 'shell.execute')!;
      const saved = JSON.parse((starter.result as { content: string }).content);
      const { guidance: _guidance, ...receipt } = presented;
      expect(saved).toEqual(receipt);
    } finally {
      await f.close();
    }
  }
});

test('the current Shell model surface has three tools and rejects hidden legacy parameters before execution', async () => {
  const f = await fixture([[finish]]);
  try {
    const tools = f.extension.tools!;
    const historical: ToolCall[] = [
      {
        id: 'historical-launch',
        name: 'shell.launch',
        arguments: JSON.stringify({
          key: 'old-background',
          command: 'historical command',
          permissions: { filesystem: 'full_access', network: 'none' },
          cancellation: 'detached',
        }),
        model: { name: 'shell_launch' },
      },
      {
        id: 'historical-execute',
        name: 'shell.execute',
        arguments: JSON.stringify({
          key: 'old-foreground',
          command: 'historical command',
          timeoutMs: 100,
          permissions: { filesystem: 'workspace_write', network: 'internet' },
        }),
        model: {
          name: 'shell_execute',
          parameters: [{ path: ['timeoutMs'], name: 'execution_timeout_ms' }],
        },
      },
      {
        id: 'historical-poll',
        name: 'shell.read',
        arguments: JSON.stringify({ shellId: 8, yield_time_ms: 250 }),
        model: {
          name: 'poll_command',
          parameters: [{ path: ['shellId'], name: 'session_id' }],
        },
      },
    ];
    const surface = createModelToolSurface(
      {
        modelId: 'fixed',
        requestId: 'surface',
        messages: [{ role: 'assistant', content: '', toolCalls: historical }],
        tools: tools.map((tool) => ({
          id: tool.id,
          definitionVersion: tool.version,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      },
      new Map(tools.map((tool) => [tool.id, tool])),
    );
    expect(surface.tools.map((tool) => tool.id)).toEqual([
      'exec_command',
      'poll_command',
      'terminate_session',
    ]);
    expect(surface.tools[0]!.description).toContain(
      'Use background:true for a service or independent parallel work',
    );
    expect(surface.tools[0]!.description).toContain('wait for completion for up to 120 seconds');
    expect(surface.tools[1]!.description).toContain(
      'Pass only session_id when waiting for a result',
    );
    expect(surface.tools[0]!.inputSchema.properties).toMatchObject({
      background: {
        type: 'boolean',
        default: false,
        description: expect.stringContaining('independent work'),
      },
    });
    const lifecycle = 'Kite stops remaining child processes when the command exits';
    const fileSafety = 'perform file deletions or moves in the same shell';
    const hiddenHelper = 'use -WindowStyle Hidden unless the user explicitly requests';
    expect(surface.tools[0]!.description).not.toContain(lifecycle);
    expect(surface.tools[0]!.description).not.toContain(fileSafety);
    expect(surface.tools[0]!.description).not.toContain(hiddenHelper);
    const windows = createShellExtension({ job: f.job, permissionsSchema, windows: true });
    for (const platform of [windows, createShellExtension({ job: f.job, permissionsSchema })]) {
      const definitions = platform.tools!;
      const exposed = createModelToolSurface(
        {
          modelId: 'fixed',
          requestId: 'platform',
          messages: [],
          tools: definitions.map((tool) => ({
            id: tool.id,
            definitionVersion: tool.version,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
        },
        new Map(definitions.map((tool) => [tool.id, tool])),
      );
      expect(exposed.tools.map((t) => t.inputSchema)).toEqual(
        surface.tools.map((t) => t.inputSchema),
      );
    }
    for (const tool of windows.tools!.filter(({ id }) => id === 'shell.execute')) {
      expect(tool.description).not.toMatch(/Shell:|user locale|rg --files|ripgrep.*version/i);
      expect(tool.inputSchema.properties).toMatchObject({
        command: { type: 'string', minLength: 1, maxLength: 262144 },
        access: {
          properties: {
            network: { enum: ['local', 'public', 'internet', 'preview', 'localhost'] },
          },
        },
      });
    }
    const { description } = windows.tools!.find(({ id }) => id === 'shell.execute')!;
    expect(description).toContain(fileSafety);
    expect(description).toContain('Remove-Item or Move-Item with -LiteralPath');
    expect(description).toContain('verify that each resolved absolute target');
    expect(description).toContain(hiddenHelper);
    expect(description).toContain(`${lifecycle}.`);
    expect(description).toContain('flush changes, and close them within the same command');
    expect(description).toContain(
      'Bidirectional local named pipes may be denied under workspace_write',
    );
    expect(description).toContain('Prefer a supported single-process or standalone batch mode');
    const nativeGitBash = createShellExtension({
      job: f.job,
      permissionsSchema,
      windows: true,
      windowsNativeGitBash: true,
    }).tools!.find(({ id }) => id === 'shell.execute')!;
    expect(nativeGitBash.description).toContain(
      'ordinary Windows user file and network access follow the authorization policy',
    );
    expect(nativeGitBash.description).toContain(fileSafety);
    expect(nativeGitBash.description).toContain(lifecycle);
    expect(nativeGitBash.description).not.toContain('Bidirectional local named pipes');
    expect(nativeGitBash.inputSchema.properties).toMatchObject({
      access: {
        properties: { network: { enum: ['local', 'public', 'internet', 'preview', 'localhost'] } },
      },
    });
    expect(surface.request.messages[0]!.toolCalls).toEqual([
      {
        id: historical[0]!.id,
        name: 'shell_launch',
        arguments: historical[0]!.arguments,
      },
      {
        id: historical[1]!.id,
        name: 'shell_execute',
        arguments: JSON.stringify({
          key: 'old-foreground',
          command: 'historical command',
          permissions: { filesystem: 'workspace_write', network: 'internet' },
          execution_timeout_ms: 100,
        }),
      },
      {
        id: historical[2]!.id,
        name: 'poll_command',
        arguments: JSON.stringify({ yield_time_ms: 250, session_id: 8 }),
      },
    ]);
    expect(Object.keys(surface.tools[0]!.inputSchema.properties!).sort()).toEqual(
      ['cmd', 'background', 'description', 'workdir'].sort(),
    );
    const decode = (input: Record<string, unknown>) =>
      surface.decode({
        id: 'call',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: 'read', ...input }),
      });
    expect(decode({ gui: 'Terminal' }).model?.error).toBe('invalid_tool_arguments');
    const service = decode({ background: true });
    expect(service.model?.error).toBeUndefined();
    expect(JSON.parse(service.arguments)).toEqual({ command: 'read', background: true });
    for (const input of [
      { access: { network: 'public' } },
      { access: { service: 'dev' } },
      { filesystem: 'workspace_write' },
      { network: 'internet' },
      { wait_ms: 0 },
      { max_output_tokens: 100 },
      { permissions: { filesystem: 'workspace_write', network: 'none' } },
      { key: 'not-a-model-parameter' },
      { cancellation: 'detached' },
      { timeoutMs: 1 },
      { background: true, execution_timeout_ms: 1 },
      { background: 'true' },
      { execution_timeout_ms: 1 },
      { wait_ms: -1 },
      { wait_ms: 30001 },
      { wait_ms: 1.5 },
      { yield_time_ms: 0 },
      { filesystem: 'outside' },
      { network: 'localhost' },
      { max_output_tokens: 0 },
      { max_output_tokens: 1.5 },
    ])
      expect(decode(input).model?.error).toBe('invalid_tool_arguments');
    expect(Object.keys(surface.tools[1]!.inputSchema.properties!).sort()).toEqual([
      'max_output_tokens',
      'session_id',
      'wait_ms',
    ]);
    const poll = (input: Record<string, unknown>) =>
      surface.decode({
        id: 'poll',
        name: 'poll_command',
        arguments: JSON.stringify({ session_id: 8, ...input }),
      });
    const immediatePoll = poll({ wait_ms: 0 });
    expect(immediatePoll.model?.error).toBeUndefined();
    expect(JSON.parse(immediatePoll.arguments)).toEqual({ shellId: 8, yield_time_ms: 0 });
    expect(poll({ yield_time_ms: 0 }).model?.error).toBe('invalid_tool_arguments');
    expect(poll({ wait_ms: 30001 }).model?.error).toBe('invalid_tool_arguments');
    expect(
      surface.decode({ id: 'old', name: 'shell_launch', arguments: '{"key":"x","command":"x"}' })
        .model?.error,
    ).toBe('tool_not_available');
    expect(f.started).toEqual([]);
  } finally {
    await f.close();
  }
});

test('completed searches and listings can share output while each Shell job stays independent', async () => {
  const text = Array.from({ length: 80 }, (_, i) => `src/module-${i}.ts`).join('\n');
  const f = await fixture(
    [
      ...['rg --files', 'ls src', 'rg --files', 'ls src'].map((cmd) =>
        calls(['exec_command', { cmd }]),
      ),
      [finish],
    ],
    false,
    false,
    [{ type: 'output', stream: 'stdout', content: text }],
  );
  try {
    const view = await f.run();
    const tools = new Map<string, OptimizationTool>();
    const history = await (f.runtime as AgentRuntime).modelMessages(
      's',
      f.expectedStoreId,
      undefined,
      'owner',
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { optimizationTools: tools },
    );
    const jobs = view.executions.filter((e) => e.definitionId === 'shell.command');
    expect(jobs).toHaveLength(4);
    expect([...tools.values()]).toEqual(['shell', 'shell', 'shell', 'shell']);
    const changes = optimizeToolHistory(history, tools, new AbortController().signal);
    expect(changes.size).toBe(1);
    const results = applyToolHistory(history, changes)
      .filter((m) => m.role === 'tool')
      .map((m) => JSON.parse(m.content));
    expect(results[0].output).toContain('session_id=2');
    expect(results.map((r) => r.session_id)).toEqual([1, 2, 3, 4]);
    expect(results.slice(1).every((r) => r.output === text)).toBe(true);
    expect(new Set(results.map((r) => r.execution_id)).size).toBe(4);
    expect(
      history.filter((m) => m.role === 'tool').every((m) => JSON.parse(m.content).output === text),
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('default foreground execution waits for one original Job and preserves its reference and durable output', async () => {
  const f = await fixture([
    calls(['exec_command', { cmd: 'one read' }]),
    calls(['poll_command', { session_id: 'original', wait_ms: 0 }]),
    [finish],
  ]);
  try {
    const view = await f.run();
    const shell = f.model.requests[0]!.tools!.find((tool) => tool.id === 'exec_command')!;
    expect(shell.description).not.toContain(
      'Prefer rg for text search and rg --files for file discovery',
    );
    expect(shell.description).toStartWith(
      'Run one supervised shell command. Always pass the complete command in `cmd`',
    );
    expect(shell.description).toContain('{"cmd":"git status --short"}');
    expect(shell.inputSchema.required).toEqual(['cmd']);
    expect(shell.description).not.toContain('execution_timeout_ms');
    expect(shell.description).not.toContain('commands required by the active skill');
    expect(shell.inputSchema.properties).toMatchObject({
      cmd: { description: 'Required shell command.', minLength: 1 },
      background: {
        description: expect.stringContaining('independent work'),
      },
    });
    expect(shell.inputSchema.properties).not.toHaveProperty('network');
    const jobs = view.executions.filter((execution) => execution.kind === 'job');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.status).toBe('succeeded');
    expect(f.started).toEqual([jobs[0]!.id]);
    expect(f.inputs).toEqual([{ command: 'one read' }]);
    const result = view.executions.find(
      (execution) => execution.definitionId === 'shell.execute',
    )!.result;
    expect(result).toMatchObject({
      outcome: 'succeeded',
      details: {
        ref: { executionId: jobs[0]!.id },
        session_id: 1,
        terminal: true,
        has_more: false,
        output: 'original durable output\n',
      },
    });
    expect(shell.inputSchema.properties).not.toHaveProperty('execution_timeout_ms');
    expect(shellReceipt(f.model.requests[1]!)).toMatchObject({
      session_id: 1,
      output: 'original durable output\n',
      exit_code: 0,
    });
    expect(shellReceipt(f.model.requests[2]!)).toMatchObject({
      session_id: 1,
      terminal: true,
      has_more: false,
      output: '',
    });
    expect(readFileSync(join(f.root, 'effects'), 'utf8')).toBe(`${jobs[0]!.id}\n`);
    const page = await f.store.listBackgroundExecutions({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'owner',
      rootSessionId: 's',
      includeSourceTool: true,
    });
    const original = page.items.find((item) => item.execution.id === jobs[0]!.id)!;
    expect(original.sourceTool).toMatchObject({
      definitionId: 'shell.execute',
      definitionVersion: '1',
    });
    expect(original.sourceTool).not.toHaveProperty('background');
  } finally {
    await f.close();
  }
});

test('foreground and original Shell read preserve interleaved output bytes across the row limit', async () => {
  const output: JobEvent[] = [
    { type: 'output', stream: 'stdout', content: '  A: par' },
    { type: 'output', stream: 'stdout', content: 'tial  \r' },
    { type: 'output', stream: 'stdout', content: '\n' },
    { type: 'output', stream: 'stderr', content: '\tB: warning \r\n' },
    { type: 'output', stream: 'stdout', content: ' C: back' },
    ...Array.from(
      { length: 194 },
      (): JobEvent => ({ type: 'output', stream: 'stdout', content: 'x' }),
    ),
    { type: 'output', stream: 'stdout', content: ' end\t' },
    { type: 'output', stream: 'stdout', content: ' of line \r\n' },
    { type: 'output', stream: 'stdout', content: '\n  ' },
  ];
  const expectedPage = `  A: partial  \r\n\tB: warning \r\n C: back${'x'.repeat(194)} end\t`;
  const expectedOutput = `${expectedPage} of line \r\n\n  `;
  const f = await fixture(
    [
      calls(['exec_command', { cmd: 'emit interleaved output' }]),
      calls(['poll_command', { session_id: 'original' }]),
      [finish],
    ],
    false,
    false,
    output,
  );
  try {
    const view = await f.run();
    const job = view.executions.find((entry) => entry.definitionId === 'shell.command')!;
    expect(job.result).toMatchObject({ outcome: 'succeeded', details: { exitCode: 0 } });
    expect(f.started).toEqual([job.id]);
    expect(f.inputs).toEqual([{ command: 'emit interleaved output' }]);
    expect(readFileSync(join(f.root, 'effects'), 'utf8')).toBe(`${job.id}\n`);
    const first = shellReceipt(f.model.requests[1]!);
    const next = shellReceipt(f.model.requests[2]!);
    expect(first.output).toBe(expectedOutput);
    expect(next.output).toBe('');
    for (const [name, receipt, hasMore] of [
      ['shell.execute', first, false],
      ['shell.read', next, false],
    ] as const) {
      const stored = view.executions.find((entry) => entry.definitionId === name)!.result!;
      expect(receipt).toMatchObject({
        session_id: 1,
        exit_code: 0,
        terminal: true,
        has_more: hasMore,
      });
      expect(stored).toMatchObject({
        outcome: 'succeeded',
        details: { ref: { executionId: job.id }, output: receipt.output, has_more: hasMore },
      });
      const saved = JSON.parse((stored as { content: string }).content);
      expect(receipt).toEqual(
        name === 'shell.execute'
          ? {
              ...saved,
              guidance: expect.stringContaining('Continue without polling this session'),
            }
          : saved,
      );
    }
  } finally {
    await f.close();
  }
});

test('insufficient model input capacity prevents a Shell dispatch before any effect', async () => {
  const f = await fixture(
    [calls(['exec_command', { cmd: 'emit output' }]), [finish]],
    false,
    false,
    [],
    2000,
  );
  try {
    const view = await f.run();
    expect(view.runs[0]?.reason).toBe('compression_insufficient_space');
    expect(f.started).toEqual([]);
  } finally {
    await f.close();
  }
});

test('large Shell output keeps the supervised cursor and saves only the output section received by the model', async () => {
  const chunks = Array.from({ length: 180 }, (_, index) => {
    const prefix = `chunk-${String(index).padStart(3, '0')}: `;
    return `${prefix}${'x'.repeat(16384 - prefix.length - 1)}\n`;
  });
  const f = await fixture(
    [
      calls(['exec_command', { cmd: 'emit output', max_output_tokens: 500 }]),
      calls(['poll_command', { session_id: 'original', max_output_tokens: 64 }]),
      [finish],
    ],
    false,
    false,
    chunks.map((content) => ({ type: 'output', stream: 'stdout', content })),
    16384,
    undefined,
    undefined,
    true,
  );
  try {
    const view = await f.run();
    const job = view.executions.find((entry) => entry.definitionId === 'shell.command')!;
    const tool = view.executions.find((entry) => entry.definitionId === 'shell.execute')!;
    expect(f.started).toEqual([job.id]);
    expect(f.inputs).toEqual([{ command: 'emit output' }]);
    expect(job.status).toBe('succeeded');
    const saved = await f.store.listExecutionOutput({ executionId: job.id, limit: 200 });
    const retained = saved.items.map((item) => item.content).join('');
    const omitted = saved.items.filter((item) => item.droppedBytes !== '0');
    expect(retained).toStartWith(chunks[0]!);
    expect(retained).toEndWith(chunks.at(-1)!);
    expect(retained).not.toContain('chunk-090');
    expect(Buffer.byteLength(retained)).toBeLessThanOrEqual(1024 * 1024);
    expect(omitted).toHaveLength(1);
    expect(omitted[0]!.droppedBytes).toBe(String(chunks.length * 16384 - retained.length));
    expect(view.runs.map((run) => run.status)).toEqual(['completed']);
    const started = shellReceipt(f.model.requests[1]!);
    const read = shellReceipt(f.model.requests[2]!);
    expect(started.output).toStartWith('chunk-000');
    expect(Buffer.byteLength(started.output)).toBeLessThanOrEqual(2000);
    expect(Buffer.byteLength(read.output)).toBe(256);
    expect(started.output + read.output).toBe(
      retained.slice(0, started.output.length + read.output.length),
    );
    const poll = view.executions.find((entry) => entry.definitionId === 'shell.read')!;
    for (const [entry, receipt, offset] of [
      [tool, started, 0],
      [poll, read, started.output.length],
    ] as const) {
      expect(receipt).toMatchObject({ session_id: 1, terminal: true, has_more: true });
      expect(entry.result).toMatchObject({
        details: {
          truncated: true,
          output: receipt.output,
          ref: { executionId: job.id },
          outputStart: { afterSeq: '0', offset },
          outputPosition: { afterSeq: '0', offset: offset + receipt.output.length },
        },
      });
      expect(JSON.parse((entry.result as { content: string }).content)).toEqual(receipt);
    }
  } finally {
    await f.close();
  }
});

test('background output keeps its live cursor and publishes both stream gaps before the cancelled Job settles', async () => {
  const first = 'first\n';
  const middle = 'x'.repeat(32768);
  const last = 'last stderr\n';
  const f = await fixture(
    [calls(['exec_command', { cmd: 'emit background output', background: true }]), [finish]],
    true,
    false,
    [
      { type: 'output', stream: 'stdout', content: first },
      ...Array.from(
        { length: 48 },
        (): JobEvent => ({
          type: 'output',
          stream: 'stdout',
          content: middle,
        }),
      ),
      { type: 'output_dropped', stream: 'stderr', bytes: '31' },
      { type: 'output', stream: 'stderr', content: last },
    ],
  );
  try {
    const view = await f.run();
    const job = await until(
      async () =>
        (await f.store.listExecutions('s')).find((entry) => entry.definitionId === 'shell.command'),
      (entry) => entry?.status === 'running',
    );
    const live = await until(
      () => f.store.listExecutionOutput({ executionId: job!.id }),
      (page) => page.items.length === 16,
    );
    expect(live.items[0]!.content).toBe(first);
    expect(live.items.every((item) => item.droppedBytes === '0')).toBeTrue();
    expect(live.items.some((item) => item.content === last)).toBeFalse();
    expect(view.executions.find((entry) => entry.definitionId === 'shell.execute')?.status).toBe(
      'succeeded',
    );
    await f.store.cancelCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 's',
      commandId: 'stop-exact-job',
      targetCommandId: job!.originCommandId,
      subjectId: 'owner',
    });
    await until(
      () => f.store.getExecution(job!.id),
      (entry) => entry?.status === 'cancelled',
    );
    const next = await f.store.listExecutionOutput({
      executionId: job!.id,
      afterSeq: live.highWaterSeq,
    });
    expect(next.items.at(-1)!.content).toBe(last);
    const gaps = next.items.filter((item) => item.droppedBytes !== '0');
    expect(gaps).toEqual([
      expect.objectContaining({
        stream: 'stdout',
        droppedBytes: String(48 * middle.length - live.items.slice(1).length * middle.length),
      }),
      expect.objectContaining({ stream: 'stderr', droppedBytes: '31' }),
    ]);
    expect(
      (
        await f.store.listExecutionOutput({
          executionId: job!.id,
          upperSeq: live.highWaterSeq,
        })
      ).items,
    ).toEqual(live.items);
    expect(f.started).toEqual([job!.id]);
  } finally {
    await f.close();
  }
});

test('background execution accepts one original Job and read/wait/stop keep that exact execution', async () => {
  const f = await fixture(
    [
      calls(['exec_command', { cmd: 'held read', background: true }]),
      calls(['poll_command', { session_id: 'original', wait_ms: 50 }]),
      calls(['poll_command', { session_id: 'original', wait_ms: 0 }]),
      calls(['terminate_session', { session_id: 'original' }]),
      calls(['poll_command', { session_id: 'original', wait_ms: 0 }]),
      [finish],
    ],
    true,
  );
  try {
    const view = await f.run();
    const jobs = view.executions.filter((execution) => execution.kind === 'job');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.status).toBe('cancelled');
    expect(f.started).toEqual([jobs[0]!.id]);
    expect(f.cancelled).toEqual([jobs[0]!.id]);
    expect(
      view.executions.find((execution) => execution.definitionId === 'shell.execute')!.result,
    ).toMatchObject({
      outcome: 'succeeded',
      details: { session_id: 1, terminal: false, ref: { executionId: jobs[0]!.id } },
    });
    const receipts = f.model.requests.slice(1).map(shellReceipt);
    expect(receipts.map((r) => r.session_id)).toEqual([1, 1, 1, 1, 1]);
    expect(
      receipts
        .slice(0, 3)
        .map((r) => r.output)
        .join(''),
    ).toBe('original durable output\n');
    expect(receipts[3]).toMatchObject({
      cancel_requested: true,
      terminal: true,
      status: 'cancelled',
    });
    expect(receipts[4]).toMatchObject({ terminal: true, status: 'cancelled', output: '' });
    expect(readFileSync(join(f.root, 'effects'), 'utf8')).toBe(`${jobs[0]!.id}\n`);
    const scope = { expectedStoreId: f.expectedStoreId, subjectId: 'owner', rootSessionId: 's' };
    const page = await f.store.listBackgroundExecutions({ ...scope, includeSourceTool: true });
    expect(page.items.find((item) => item.execution.id === jobs[0]!.id)!.sourceTool).toMatchObject({
      definitionId: 'shell.execute',
      definitionVersion: '1',
      background: true,
    });
    const plain = await f.store.listBackgroundExecutions(scope);
    expect(plain.items.find((item) => item.execution.id === jobs[0]!.id)).not.toHaveProperty(
      'sourceTool',
    );
  } finally {
    await f.close();
  }
});

test('reentering one persisted Tool identity reuses its original Job even when display description changes', async () => {
  const f = await fixture(
    [
      calls(['exec_command', { cmd: 'one original effect', description: 'Initial display' }]),
      calls(['poll_command', { session_id: 'original' }]),
      [finish],
    ],
    false,
    true,
  );
  try {
    const view = await f.run();
    const jobs = view.executions.filter((execution) => execution.kind === 'job');
    expect(jobs).toHaveLength(1);
    expect(f.started).toEqual([jobs[0]!.id]);
    expect(f.inputs).toEqual([{ command: 'one original effect' }]);
    expect(readFileSync(join(f.root, 'effects'), 'utf8')).toBe(`${jobs[0]!.id}\n`);
    expect(
      view.executions.filter((execution) => execution.definitionId === 'shell.execute'),
    ).toHaveLength(1);
    const receipt = shellReceipt(f.model.requests[1]!);
    expect(Number.isSafeInteger(receipt.session_id)).toBeTrue();
    expect(receipt.session_id).toBeGreaterThan(0);
    expect(receipt.output).toBe('original durable output\n');
    expect(shellReceipt(f.model.requests[2]!)).toMatchObject({
      session_id: receipt.session_id,
      output: '',
      terminal: true,
    });
    expect(view.executions.find((e) => e.definitionId === 'shell.read')!.result).toMatchObject({
      details: { ref: { executionId: jobs[0]!.id } },
    });
  } finally {
    await f.close();
  }
});

test('invalid new model arguments create no Job and preserve ordinary independent batch execution', async () => {
  const invalid = [
    { background: true, execution_timeout_ms: 1 },
    { filesystem: 'full_access' },
    { access: { network: 'public' } },
    { wait_ms: 0 },
    { max_output_tokens: 500 },
    { network: 'internet' },
    { filesystem: 'unknown' },
    { network: 'unknown' },
    { cancellation: 'detached' },
    { permissions: { filesystem: 'full_access', network: 'internet' } },
    { key: 'not-a-model-parameter' },
    { wait_ms: 30001 },
  ];
  const f = await fixture([
    calls(
      ...invalid.map((input): [string, Record<string, unknown>] => [
        'exec_command',
        { cmd: 'must not execute', ...input },
      ]),
      ['fixture.probe', {}],
    ),
    [finish],
  ]);
  try {
    const view = await f.run();
    expect(view.runs[0]!.status).toBe('completed');
    expect(view.executions.filter((execution) => execution.kind === 'job')).toEqual([]);
    expect(f.started).toEqual([]);
    expect(f.probes()).toBe(1);
    const tools = view.executions.filter((execution) => execution.definitionId === 'shell.execute');
    expect(tools).toHaveLength(invalid.length);
    expect(tools.every((execution) => execution.status === 'failed')).toBe(true);
    expect(f.model.requests).toHaveLength(2);
    expect(
      f.model.requests[1]!.messages.filter(
        (message) =>
          message.role === 'tool' &&
          message.content.includes('arguments do not match the tool schema'),
      ),
    ).toHaveLength(invalid.length);
  } finally {
    await f.close();
  }
});

for (const replaceExecutor of [false, true]) {
  test(`durable cancellation during a ${replaceExecutor ? 'lookalike' : 'native'} output poll preserves the original effect and cursor`, async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const f = await fixture(
      [
        calls(['exec_command', { cmd: 'held read', background: true }]),
        calls(['poll_command', { session_id: 1 }]),
        [finish],
      ],
      true,
      false,
      [],
      undefined,
      undefined,
      replaceExecutor ? () => {} : undefined,
    );
    const listExecutionOutput = f.store.listExecutionOutput.bind(f.store);
    f.store.listExecutionOutput = async (query) => {
      if (f.model.requests.length === 2) {
        entered.resolve();
        await release.promise;
      }
      return listExecutionOutput(query);
    };
    try {
      const work = f.run();
      void work.catch(() => {});
      await entered.promise;
      const rows = await f.store.listExecutions('s');
      const poll = rows.find(({ definitionId }) => definitionId === 'shell.read')!;
      const job = rows.find(({ definitionId }) => definitionId === 'shell.command')!;
      expect(poll.authorization?.dispatched).toBe(true);
      expect(job.status).toBe('running');
      await f.runtime.cancelRun({
        expectedStoreId: f.expectedStoreId,
        subjectId: 'owner',
        sessionId: 's',
        commandId: 'cancel-poll',
        runId: poll.runId!,
      });
      release.resolve();
      await work;
      const receipt = await f.store.getExecution(poll.id);
      const outcome = replaceExecutor ? 'outcome_unknown' : 'cancelled';
      expect(receipt?.cancelRequestedAt).toBeNumber();
      expect(receipt?.status).toBe(outcome);
      expect(receipt?.result).toEqual({
        outcome,
        content: 'cancel_requested',
        details: {
          code: 'cancel_requested',
          dispatchCommitted: true,
          adapterAttempted: true,
        },
      });
      await until(
        () => f.store.getExecution(job.id),
        (execution) => execution?.status === 'cancelled',
      );
      expect(f.started).toEqual([job.id]);
      expect(f.cancelled).toEqual([job.id]);
      expect(f.model.requests).toHaveLength(2);
    } finally {
      release.resolve();
      f.store.listExecutionOutput = listExecutionOutput;
      await f.close();
    }
  }, 15000);
}

test('background work remains attached when its active parent Run is cancelled', async () => {
  const f = await fixture(
    [
      calls(['exec_command', { cmd: 'held read', background: true }]),
      calls(['fixture.block', {}]),
      [finish],
    ],
    true,
  );
  try {
    const work = f.run();
    const rows = await until(
      () => f.store.listExecutions('s'),
      (executions) =>
        executions.some(
          (execution) =>
            execution.definitionId === 'fixture.block' &&
            ['dispatching', 'running'].includes(execution.status),
        ) &&
        executions.some((execution) => execution.kind === 'job' && execution.status === 'running'),
    );
    const parent = rows.find((execution) => execution.definitionId === 'fixture.block')!;
    const job = rows.find((execution) => execution.kind === 'job')!;
    await f.runtime.cancelRun({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'owner',
      sessionId: 's',
      commandId: 'cancel-parent',
      runId: parent.runId!,
    });
    await work;
    const stopped = await until(
      () => f.store.getExecution(job.id),
      (execution) => execution?.status === 'cancelled',
    );
    expect(stopped!.id).toBe(job.id);
    expect(f.started).toEqual([job.id]);
    expect(f.cancelled).toEqual([job.id]);
    expect(
      (await f.store.listExecutions('s')).filter((execution) => execution.kind === 'job'),
    ).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 15000);

test.each([
  ['completed without output', false, 'succeeded'],
  ['running without output', true, 'running'],
] as const)('the current Shell receipt for a command %s distinguishes completion from silence', async (_name, hold, status) => {
  const f = await fixture(
    [calls(['exec_command', { cmd: 'silent command', background: hold }]), [finish]],
    hold,
    false,
    [],
  );
  try {
    const view = await f.run();
    const starter = view.executions.find(
      (execution) => execution.definitionId === 'shell.execute',
    )!;
    const original = view.executions.find((execution) => execution.kind === 'job')!;
    expect(f.started).toEqual([original.id]);
    expect(
      view.executions.filter((execution) => execution.definitionId === 'shell.read'),
    ).toHaveLength(0);
    const description = f.model.requests[0]!.tools!.find(
      (tool) => tool.id === 'exec_command',
    )!.description;
    expect(description).toContain('only when you need the result to proceed');
    expect(description).toContain('read remaining output when has_more:true');
    expect(description).toContain(
      'terminal:true and has_more:false, continue the task without polling',
    );
    const stored = JSON.parse((starter.result as { content: string }).content);
    expect(stored).toMatchObject({ status, terminal: !hold, has_more: false, output: '' });
    expect(stored).not.toHaveProperty('guidance');
    const feedback = f.model.requests[1]!.messages.find((message) =>
      message.sourceIds?.includes(starter.id),
    )!;
    const presented = JSON.parse(feedback.content);
    if (hold) {
      expect(presented).toEqual(stored);
    } else {
      expect(
        f.model.requests[1]!.messages.filter(
          (m) => m.role === 'user' && m.content.includes('"session_id":'),
        ),
      ).toHaveLength(0);
      expect(stored.exit_code).toBe(0);
      expect(presented).toEqual({
        ...stored,
        guidance:
          'The command succeeded and all retained output has been delivered. Continue without polling this session.',
      });
    }
  } finally {
    await f.close();
  }
});

test('a background Shell previews only on the next owning request without consuming poll output', async () => {
  const stdout = `unread-start:${'x'.repeat(6000)}:unread-end`;
  const readAlready = 'verify-this-line-is-not-repeated';
  const { promise: prefix, resolve: allowPrefix } = Promise.withResolvers<void>();
  const { promise: emit, resolve: allowOutput } = Promise.withResolvers<void>();
  const { promise: settle, resolve: allowTerminal } = Promise.withResolvers<void>();
  async function* delayed(): AsyncIterable<JobEvent> {
    await prefix;
    yield { type: 'output', stream: 'stdout', content: readAlready };
    await emit;
    yield { type: 'output', stream: 'stdout', content: stdout };
    await settle;
  }
  const f = await fixture(
    [
      calls(['exec_command', { cmd: 'printf test', background: true }]),
      [finish],
      calls(['poll_command', { session_id: 'original', wait_ms: 0 }]),
      [finish],
      [finish],
      calls(['poll_command', { session_id: 'original' }]),
      [finish],
    ],
    false,
    false,
    delayed(),
  );
  const submit = async (sessionId: string, commandId: string) => {
    await f.runtime.submitCommand({
      sessionId,
      commandId,
      subjectId: 'owner',
      expectedStoreId: f.expectedStoreId,
      request: { kind: 'run.start', content: 'Continue with the next natural user input.' },
    });
    await f.runtime.waitForCommand(commandId);
  };
  const completion = (request: ModelRequest) =>
    request.messages.filter(
      (message) => message.role === 'user' && message.content.includes('"shell_completion"'),
    );
  try {
    await f.run();
    const launch = shellReceipt(f.model.requests[1]!);
    expect(launch.output).toBe('');
    const original = (await f.store.listExecutions('s')).find(({ kind }) => kind === 'job')!;
    allowPrefix();
    await until(
      () => f.store.listExecutionOutput({ executionId: original.id, afterSeq: '0', limit: 8 }),
      ({ items }) => items.some(({ content }) => content === readAlready),
    );
    expect(f.model.requests).toHaveLength(2);
    await submit('s', 'read-prefix');
    expect(shellReceipt(f.model.requests[3]!).output).toBe(readAlready);
    expect(completion(f.model.requests[3]!)).toHaveLength(0);
    allowOutput();
    await until(
      () => f.store.listExecutionOutput({ executionId: original.id, afterSeq: '0', limit: 8 }),
      ({ items }) => items.some(({ content }) => content === stdout),
    );
    expect(f.model.requests).toHaveLength(4);
    allowTerminal();
    await until(
      () => f.store.getExecution(original.id),
      (execution) => execution?.status === 'succeeded',
    );
    await Bun.sleep(50);
    expect(f.model.requests).toHaveLength(4);
    await f.runtime.createSession({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'owner',
      commandId: 'create-unrelated',
      sessionId: 'unrelated',
      workspaceId: 'w',
      title: 'unrelated',
    });
    await submit('unrelated', 'other-input');
    expect(completion(f.model.requests[4]!)).toHaveLength(0);
    expect(JSON.stringify(f.model.requests[4]!.messages)).not.toContain('unread-start:');
    await submit('s', 'continue-owning');
    const notes = completion(f.model.requests[5]!);
    expect(notes).toHaveLength(1);
    const observed = await (f.runtime as AgentRuntime).modelMessages(
      's',
      f.expectedStoreId,
      undefined,
      'owner',
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { recordedTools: new Map() },
    );
    expect(
      observed.filter((message) => message.sourceIds?.[0] === notes[0]!.sourceIds?.[0]),
    ).toEqual(notes);
    const { content } = notes[0]!;
    const result = JSON.parse(content.slice(content.indexOf('{'))) as Record<string, unknown>;
    expect(result).toMatchObject({
      kind: 'shell_completion',
      session_id: launch.session_id,
      status: 'succeeded',
      terminal: true,
      exit_code: 0,
      has_more: true,
    });
    expect(typeof result.output_preview).toBe('string');
    const preview = result.output_preview as string;
    expect(preview).toContain('unread-start:');
    expect(preview).not.toContain(readAlready);
    expect(Buffer.byteLength(preview)).toBeLessThanOrEqual(768);
    expect(shellReceipt(f.model.requests[6]!).output).toBe(stdout);
    expect(completion(f.model.requests[6]!)).toHaveLength(1);
    expect(f.started).toEqual([original.id]);
  } finally {
    allowPrefix();
    allowOutput();
    allowTerminal();
    await f.close();
  }
}, 15000);

for (const late of [false, true])
  test(`a failed background Shell ${late ? 'reports its exact exit once' : 'does not repeat an already known exit'}`, async () => {
    const { promise: delayed, resolve: settle } = Promise.withResolvers<void>();
    async function* output(): AsyncIterable<JobEvent> {
      if (late) await delayed;
      yield { type: 'output', stream: 'stderr', content: 'fixture failed intentionally' };
    }
    const f = await fixture(
      [calls(['exec_command', { cmd: 'exit 7', background: true }]), [finish], [finish]],
      false,
      false,
      output(),
      undefined,
      { outcome: 'failed', details: { exitCode: 7 } },
    );
    try {
      const view = await f.run();
      const first = f.model.requests[1]!;
      const starter = view.executions.find(({ definitionId }) => definitionId === 'shell.execute')!;
      expect(JSON.parse((starter.result as { content: string }).content)).toMatchObject(
        late ? { terminal: false } : { terminal: true, status: 'failed', exit_code: 7 },
      );
      if (!late) {
        const feedback = first.messages.find((message) => message.sourceIds?.includes(starter.id));
        expect(feedback?.content).toContain('"exit_code":7');
      }
      settle();
      const original = await until(
        async () => (await f.store.listExecutions('s')).find(({ kind }) => kind === 'job'),
        (job) => job?.status === 'failed',
      );
      await f.runtime.submitCommand({
        expectedStoreId: f.expectedStoreId,
        subjectId: 'owner',
        commandId: 'inspect-failure',
        sessionId: 's',
        request: { kind: 'run.start', content: 'Continue after the fixture command.' },
      });
      await f.runtime.waitForCommand('inspect-failure');
      const next = f.model.requests[2]!;
      for (const request of late ? [first] : [first, next])
        expect(
          request.messages.filter(
            (message) => message.role === 'user' && message.content.includes('"session_id":'),
          ),
        ).toHaveLength(0);
      if (late) {
        const notes = next.messages.filter(
          (message) => message.role === 'user' && message.content.includes('"shell_completion"'),
        );
        expect(notes).toHaveLength(1);
        const content = notes[0]!.content;
        expect(JSON.parse(content.slice(content.indexOf('{')))).toMatchObject({
          kind: 'shell_completion',
          session_id: shellReceipt(first).session_id,
          status: 'failed',
          terminal: true,
          exit_code: 7,
          output_preview: 'fixture failed intentionally',
          has_more: false,
        });
      }
      expect(f.started).toEqual([original!.id]);
      expect(f.model.requests).toHaveLength(3);
    } finally {
      settle();
      await f.close();
    }
  });

test('the current Shell session resumes output after reopening the Store without replaying its Job', async () => {
  const f = await fixture(
    [calls(['exec_command', { cmd: 'current persisted command', max_output_tokens: 1 }]), [finish]],
    false,
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
  );
  let reopened: ReturnType<typeof createRuntime> | undefined;
  let coldStore: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  try {
    const view = await f.run();
    const original = view.executions.find((execution) => execution.kind === 'job')!;
    expect(f.started).toEqual([original.id]);
    expect(original.status).toBe('succeeded');
    const starter = view.executions.find(
      (execution) => execution.definitionId === 'shell.execute',
    )!;
    expect(starter.status).toBe('succeeded');
    const { session_id: sessionId } = (starter.result as { details: { session_id: number } })
      .details;
    expect(starter.result).toMatchObject({
      details: {
        session_id: expect.any(Number),
        output: 'orig',
        terminal: true,
        has_more: true,
        ref: { executionId: original.id },
      },
    });
    const firstFeedback = f.model.requests[1]!.messages.find((message) =>
      message.sourceIds?.includes(starter.id),
    )!;
    expect(JSON.parse(firstFeedback.content)).toMatchObject({
      terminal: true,
      has_more: true,
      output: 'orig',
    });
    expect(JSON.parse(firstFeedback.content)).not.toHaveProperty('guidance');
    const completion = f.model.requests[1]!.messages.find(
      (m) => m.role === 'user' && m.content.includes('"session_id":'),
    );
    expect(completion?.content).toContain('poll_command');
    expect(completion?.content).toContain('"has_more":true');
    await f.runtime.close();
    coldStore = await openSqliteStore({ dataRoot: join(f.root, 'data'), profile: 'test' });
    const model = createFixedModel([calls(['poll_command', { session_id: sessionId }]), [finish]]);
    reopened = createRuntime({
      store: coldStore,
      model,
      modelId: 'fixed',
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'fixture-allow' };
        },
      },
      extensions: [createShellExtension({ job: f.job, permissionsSchema })],
    });
    await reopened.submitCommand({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'owner',
      sessionId: 's',
      commandId: 'cold-read',
      request: {
        kind: 'run.start',
        content: 'Continue reading the original Shell output.',
      },
    });
    await reopened.waitForCommand('cold-read');
    const rows = await coldStore.listExecutions('s');
    expect(
      rows.filter((execution) => execution.kind === 'job').map((execution) => execution.id),
    ).toEqual([original.id]);
    expect(f.started).toEqual([original.id]);
    expect(readFileSync(join(f.root, 'effects'), 'utf8')).toBe(`${original.id}\n`);
    const readers = rows.filter((execution) => execution.definitionId === 'shell.read');
    expect(readers).toHaveLength(1);
    expect(readers[0]).toMatchObject({
      status: 'succeeded',
      result: {
        details: {
          session_id: sessionId,
          output: 'inal durable output\n',
          terminal: true,
          has_more: false,
          ref: { executionId: original.id },
        },
      },
    });
    expect(
      model.requests[1]!.messages.find((message) => message.sourceIds?.includes(readers[0]!.id)),
    ).toMatchObject({ role: 'tool', content: expect.stringContaining('inal durable output') });
  } finally {
    if (reopened) await reopened.close();
    else if (coldStore) await coldStore.close();
    await f.close();
  }
});

for (const background of [false, true])
  test('steering interrupts ' +
    (background ? 'a poll' : 'a foreground wait') +
    ' without restarting or cancelling the original Job', async () => {
    const f = await fixture(
      [
        calls(['exec_command', { cmd: 'held read', background }]),
        ...(background ? [calls(['poll_command', { session_id: 1 }])] : []),
        [finish],
      ],
      true,
      false,
      [],
    );
    const work = f.run();
    void work.catch(() => undefined);
    try {
      await until(
        () => f.store.listExecutions('s'),
        (rows) =>
          rows.some((r) => r.kind === 'job' && r.status === 'running') &&
          (!background ||
            rows.some(
              (r) =>
                r.definitionId === 'shell.read' && ['running', 'dispatching'].includes(r.status),
            )),
      );
      const view = await f.store.getView('s');
      await f.runtime.submitCommand({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        subjectId: 'owner',
        commandId: 'steer',
        request: {
          kind: 'input.steer',
          targetRunId: view.runs[0]!.id,
          contextSelectionId: view.session.contextSelectionId,
          content: 'Please keep the original task running and report current status.',
        },
      });
      await f.runtime.waitForCommand('work', { timeoutMs: 4000 });
      await work;
      expect((await f.store.getCommand('steer'))?.status).toBe('applied');
      expect(f.started).toHaveLength(1);
      expect(f.cancelled).toHaveLength(0);
      expect((await f.store.getExecution(f.started[0]!))?.status).toBe('running');
      expect(f.model.requests).toHaveLength(background ? 3 : 2);
      expect(
        f.model.requests
          .at(-1)!
          .messages.some((m) => m.content?.includes('Please keep the original task running')),
      ).toBe(true);
    } finally {
      await f.close();
      await work.catch(() => undefined);
    }
  }, 12000);

test('default polling coalesces live rows and returns the terminal tail once', async () => {
  const lines = Array.from({ length: 210 }, (_, i) => `row${i}\n`);
  const gate = Promise.withResolvers<void>();
  async function* output(): AsyncIterable<JobEvent> {
    await gate.promise;
    for (let i = 0; i < lines.length; i++) {
      yield { type: 'output', stream: 'stdout', content: lines[i]! };
      if (i < 5) await Bun.sleep(70);
    }
  }
  const f = await fixture(
    [
      calls(['exec_command', { cmd: 'build', background: true }]),
      calls(['poll_command', { session_id: 1 }]),
      [finish],
    ],
    false,
    false,
    output(),
  );
  const work = f.run();
  void work.catch(() => undefined);
  try {
    await until(
      () => f.store.listExecutions('s'),
      (rows) =>
        rows.some(
          (r) => r.definitionId === 'shell.read' && ['running', 'dispatching'].includes(r.status),
        ),
    );
    gate.resolve();
    await work;
    expect(shellReceipt(f.model.requests[2]!)).toMatchObject({
      terminal: true,
      has_more: false,
      output: lines.join(''),
    });
    expect(f.started).toHaveLength(1);
    expect(f.model.requests).toHaveLength(3);
  } finally {
    gate.resolve();
    await f.close();
    await work.catch(() => undefined);
  }
}, 12000);

test('Run stop settles the model Shell tool against the original Job and does not wake the model', async () => {
  const f = await fixture([calls(['exec_command', { cmd: 'printf original' }])], true);
  const work = f.run();
  void work.catch(() => {});
  try {
    const job = await until(
      async () =>
        (await f.store.listExecutions('s')).find((e) => e.definitionId === 'shell.command'),
      (e) => e?.status === 'running',
    );
    const tool = (await f.store.listExecutions('s')).find(
      (e) => e.definitionId === 'shell.execute',
    )!;
    await f.runtime.cancelRun({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'owner',
      commandId: 'stop-running',
      sessionId: 's',
      runId: tool.runId!,
    });
    await work;
    expect(await f.store.getExecution(tool.id)).toMatchObject({
      status: 'cancelled',
      result: {
        outcome: 'cancelled',
        details: {
          status: 'cancelled',
          terminal: true,
          execution_id: tool.id,
          session_id: 1,
          ref: { executionId: job!.id },
          output: 'original durable output\n',
        },
      },
    });
    expect(await f.store.getExecution(job!.id)).toMatchObject({ status: 'cancelled' });
    expect(f.started).toEqual([job!.id]);
    expect(f.cancelled).toEqual([job!.id]);
    expect(f.model.requests).toHaveLength(1);
  } finally {
    await f.close();
  }
});
