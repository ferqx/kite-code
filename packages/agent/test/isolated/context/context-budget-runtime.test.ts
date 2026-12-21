import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../src/artifacts';
import {
  boundToolResultHistory,
  effectiveModelInputCapacity,
  estimateModelContext,
} from '../../../src/context-estimate';
import { UnifiedExecution } from '../../../src/execution';
import { ExecutionResources } from '../../../src/execution/resources';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';
import type { Json } from '../../../src/storage/types';

const huge = 'Original immutable evidence, complete record. '.repeat(14000);
const limit = 20000;
const finish = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
} as const;
const permissions = { authorize: async () => ({ allowed: true, revision: 'test' }) };

test('missing output allowance gets estimated headroom, genuine media is not base64 text', () => {
  const capacity = effectiveModelInputCapacity({}, undefined, 262144);
  expect(capacity.usableInputTokens).toBe(262144 - 4096 - Math.floor(262144 * 0.02));
  const bytes = Buffer.alloc(24);
  bytes.writeUInt32BE(1024, 16);
  bytes.writeUInt32BE(1024, 20);
  const image = { mediaType: 'image/png' as const, data: bytes.toString('base64') };
  const messages = [{ role: 'user' as const, content: 'Inspect image', images: [image] }];
  const estimate = estimateModelContext({ messages, tools: [] }).estimate.totalInputTokens;
  expect(estimate).toBeGreaterThan(2000);
  expect(estimate).toBeLessThan(4100);
});

test('fitting context retains exact tool results; oversize projection preserves pairing and direct user', () => {
  const user = { role: 'user' as const, content: 'User objective exactly' };
  const assistant = {
    role: 'assistant' as const,
    content: '',
    toolCalls: [{ id: 'call', name: 'fixture.read', arguments: '{}' }],
  };
  const tool = {
    role: 'tool' as const,
    content: huge,
    sourceIds: ['immutable-execution'],
    toolCallId: 'call',
  };
  const original = [user, assistant, tool];
  expect(boundToolResultHistory(original, 1000000)).toEqual(original);
  const projected = boundToolResultHistory(original, limit);
  expect(projected.slice(0, 2)).toEqual(original.slice(0, 2));
  expect(projected[2]).toMatchObject({
    role: 'tool',
    sourceIds: ['immutable-execution'],
    toolCallId: 'call',
  });
  expect(JSON.parse(projected[2]!.content)).toMatchObject({
    incompleteToolText: true,
    originalBytes: Buffer.byteLength(huge),
    originalToolCall: 'call',
  });
  expect(
    estimateModelContext({ messages: projected, tools: [] }).estimate.totalInputTokens,
  ).toBeLessThan(limit);
  expect(tool.content).toBe(huge);
});

for (const compression of [false, true, 'oversize-summary'] as const)
  test(`real Runtime handles latest oversized tool receipt without replay, compression=${compression}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-context-budget-'));
    const profile = { dataRoot: join(root, 'data'), profile: 'test' };
    const store = await openSqliteStore(profile);
    const identity = {
      expectedStoreId: (await store.getMetadata()).storeId,
      sessionId: 's',
      subjectId: 'owner',
    };
    const requests: ModelRequest[] = [];
    let tools = 0,
      summaries = 0,
      business = 0;
    const model: ModelAdapter = {
      async *stream(request) {
        requests.push(structuredClone(request));
        if (request.messages.some((m) => m.content.includes('SUMMARIZE_CONTEXT_FIXTURE'))) {
          summaries++;
          yield {
            type: 'text_delta',
            text:
              compression === 'oversize-summary'
                ? huge
                : 'Previous bounded business evidence summary',
          };
          yield finish;
          return;
        }
        business++;
        if (business === 1) {
          yield { type: 'tool_call', id: 'read', name: 'fixture.read', arguments: '{}' };
          yield { ...finish, reason: 'tool_calls' };
          return;
        }
        yield { type: 'text_delta', text: 'Completed user objective' };
        yield finish;
      },
    };
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      model,
      modelId: 'fixed',
      permissions,
      resolveRunConfiguration: async () => ({
        model,
        modelId: 'fixed',
        snapshot: {
          configuration: {
            models: [{ id: 'fixed', modelCapabilities: { contextWindowTokens: 25000 } }],
          },
        },
        extensions: [
          {
            id: 'fixture',
            version: '1',
            apiMajor: 1,
            tools: [
              {
                id: 'fixture.read',
                version: '1',
                description: 'Read existing evidence',
                inputSchema: { type: 'object' },
                async execute() {
                  tools++;
                  return { outcome: 'succeeded', content: huge };
                },
              },
            ],
          },
        ],
        ...(compression
          ? {
              compressor: {
                id: 'test',
                version: '1',
                windowBudget: { usableInputTokens: limit, recentHistoryTokens: 0 },
                async shouldCompress() {
                  return tools === 1 && summaries === 0;
                },
                async prepare() {
                  return { instructions: 'SUMMARIZE_CONTEXT_FIXTURE', snapshot: {} };
                },
                async validateSummary() {
                  return true;
                },
              },
            }
          : {}),
      }),
    });
    try {
      await runtime.createWorkspace({
        expectedStoreId: identity.expectedStoreId,
        id: 'w',
        name: 'w',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({
        ...identity,
        workspaceId: 'w',
        commandId: 'create',
        title: 'budget',
      });
      await runtime.submitCommand({
        ...identity,
        commandId: 'start',
        request: { kind: 'run.start', content: 'Preserve the exact user objective.' },
      });
      const command = await runtime.waitForCommand('start', { timeoutMs: 10000 });
      const run = await store.getRun((command.receipt as { runId: string }).runId);
      if (compression === 'oversize-summary') {
        expect(run?.status).toBe('failed');
        expect(tools).toBe(1);
        expect(business).toBe(1);
        expect(summaries).toBe(1);
        expect(
          (
            await store.getSelectedContext({
              expectedStoreId: identity.expectedStoreId,
              sessionId: 's',
            })
          ).compression,
        ).toBeUndefined();
        expect(
          requests.every((r) => estimateModelContext(r).estimate.totalInputTokens <= limit),
        ).toBe(true);
        return;
      }
      expect(run?.status).toBe('completed');
      expect(tools).toBe(1);
      expect(business).toBe(2);
      if (compression) expect(summaries).toBe(1);
      expect(
        requests.every((r) => estimateModelContext(r).estimate.totalInputTokens <= limit),
      ).toBe(true);
      const presented = requests.at(-1)!.messages.find((m) => m.role === 'tool')!;
      expect(presented.toolCallId).toBe('read');
      expect(JSON.parse(presented.content).incompleteToolText).toBe(true);
      const original = (await store.listExecutions('s')).find(
        (e) => e.definitionId === 'fixture.read',
      )!;
      expect((original.result as { content: string }).content).toBe(huge);
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 20000);

test('final prepared surface refuses oversize before dispatching or invoking model', async () => {
  // Exercise the real execution dispatcher with a narrowly instrumented
  // persistence port. The full Runtime+SQLite tests below/above verify
  // persisted original user/tool data independently.
  let providerCalls = 0,
    dispatches = 0;
  let result: unknown;
  const store = {
    async planExecution(input: Record<string, unknown>) {
      return { ...input, id: input.executionId, status: 'planned' };
    },
    async finishExecution(input: Record<string, unknown>) {
      result = input;
      return { ...input, id: input.executionId };
    },
    async markDispatching() {
      dispatches++;
      throw Error('oversize_must_not_dispatch');
    },
  } as unknown as ConstructorParameters<typeof UnifiedExecution>[0]['store'];
  const execution = new UnifiedExecution({
    store,
    permissions,
    resources: new ExecutionResources(),
  });
  const run = {
    id: 'r',
    sessionId: 's',
    originCommandId: 'start',
    originStoreId: 'store',
    configuration: {},
  } as Parameters<typeof execution.model>[0]['run'];
  const owner = { sessionId: 's', generation: '1', instanceId: 'owner' } as Parameters<
    typeof execution.model
  >[0]['owner'];
  const model: ModelAdapter = {
    async *stream() {
      providerCalls++;
      yield finish;
    },
  };
  await expect(
    execution.model(
      {
        run,
        owner,
        workspaceId: 'w',
        signal: new AbortController().signal,
        contextInputLimit: 1000,
      },
      model,
      {
        requestId: 'oversize',
        modelId: 'fixed',
        messages: [{ role: 'user', content: 'Exact user input and factual scope. '.repeat(1000) }],
        tools: [],
      },
      'step',
    ),
  ).rejects.toMatchObject({ code: 'compression_insufficient_space' });
  expect(providerCalls).toBe(0);
  expect(dispatches).toBe(0);
  expect(result).toMatchObject({
    status: 'failed',
    result: { code: 'compression_insufficient_space', dispatchCommitted: false },
  });
});

test('real Runtime preserves irreducible exact user input and never dispatches it or tries a summary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-irreducible-budget-'));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'test' });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const identity = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
  let providerCalls = 0;
  const model: ModelAdapter = {
    async *stream() {
      providerCalls++;
      yield finish;
    },
  };
  const runtime = createRuntime({
    store,
    model,
    modelId: 'fixed',
    permissions,
    resolveRunConfiguration: async () => ({
      model,
      modelId: 'fixed',
      snapshot: {
        configuration: {
          models: [{ id: 'fixed', modelCapabilities: { contextWindowTokens: 25000 } }],
        },
      },
      compressor: {
        id: 'budget-test',
        version: '1',
        windowBudget: { usableInputTokens: limit, recentHistoryTokens: 0 },
        async shouldCompress() {
          return true;
        },
        async prepare() {
          return { instructions: 'SUMMARIZE_CONTEXT_FIXTURE', snapshot: {} };
        },
      },
    }),
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...identity,
      workspaceId: 'w',
      commandId: 'create',
      title: 'budget',
    });
    await runtime.submitCommand({
      ...identity,
      commandId: 'start',
      request: { kind: 'run.start', content: huge },
    });
    const command = await runtime.waitForCommand('start', { timeoutMs: 10000 });
    const run = await store.getRun((command.receipt as { runId: string }).runId);
    expect(run?.status).toBe('failed');
    expect(providerCalls).toBe(0);
    expect((await store.getCommand('start'))!.request).toMatchObject({ content: huge });
    expect(
      (await store.listExecutions('s')).filter(
        (e) => e.kind === 'model' && e.status === 'succeeded',
      ),
    ).toHaveLength(0);
  } finally {
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);

test('cold Runtime recovers old oversized persisted tool text under newly configured capacity without replay', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-cold-context-budget-'));
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  let store = await openSqliteStore(profile);
  const identity = {
    expectedStoreId: (await store.getMetadata()).storeId,
    sessionId: 's',
    subjectId: 'owner',
  };
  const requests: ModelRequest[] = [];
  let calls = 0;
  const model: ModelAdapter = {
    async *stream(request) {
      requests.push(structuredClone(request));
      if (requests.length === 1) {
        yield { type: 'tool_call', id: 'original', name: 'fixture.read', arguments: '{}' };
        yield { ...finish, reason: 'tool_calls' };
        return;
      }
      yield { type: 'text_delta', text: 'The requested result' };
      yield finish;
    },
  };
  const extensions = [
    {
      id: 'fixture',
      version: '1',
      apiMajor: 1 as const,
      tools: [
        {
          id: 'fixture.read',
          version: '1',
          description: 'Read existing evidence',
          inputSchema: { type: 'object' },
          async execute() {
            calls++;
            return { outcome: 'succeeded' as const, content: huge };
          },
        },
      ],
    },
  ];
  const create = (bounded: boolean) =>
    createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      permissions,
      model,
      modelId: 'fixed',
      resolveRunConfiguration: async () => ({
        model,
        modelId: 'fixed',
        extensions,
        snapshot: (bounded
          ? {
              configuration: {
                models: [{ id: 'fixed', modelCapabilities: { contextWindowTokens: 25000 } }],
              },
            }
          : {}) as Json,
      }),
    });
  let runtime = create(false);
  try {
    await runtime.createWorkspace({
      expectedStoreId: identity.expectedStoreId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...identity,
      workspaceId: 'w',
      commandId: 'create',
      title: 'budget',
    });
    await runtime.submitCommand({
      ...identity,
      commandId: 'old',
      request: { kind: 'run.start', content: 'Read existing evidence once.' },
    });
    await runtime.waitForCommand('old', { timeoutMs: 10000 });
    expect(requests[1]!.messages.find((m) => m.role === 'tool')?.content).toBe(huge);
    const original = (await store.listExecutions('s')).find(
      (e) => e.definitionId === 'fixture.read',
    )!;
    await runtime.close();
    store = await openSqliteStore(profile);
    runtime = create(true);
    await runtime.submitCommand({
      ...identity,
      commandId: 'new',
      request: {
        kind: 'run.start',
        content: 'Continue from the original evidence without repeating the read.',
      },
    });
    const command = await runtime.waitForCommand('new', { timeoutMs: 10000 });
    expect((await store.getRun((command.receipt as { runId: string }).runId))?.status).toBe(
      'completed',
    );
    expect(calls).toBe(1);
    expect(requests.length).toBe(3);
    const newRequest = requests.at(-1)!;
    expect(estimateModelContext(newRequest).estimate.totalInputTokens).toBeLessThan(limit);
    expect(newRequest.messages.find((m) => m.role === 'tool')).toMatchObject({
      toolCallId: 'original',
      sourceIds: [original.id],
    });
    expect(
      JSON.parse(newRequest.messages.find((m) => m.role === 'tool')!.content).incompleteToolText,
    ).toBe(true);
    expect(await store.getExecution(original.id)).toEqual(original);
  } finally {
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);
