import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../src/artifacts';
import {
  computeContextProjection,
  contextBudgetBinding,
  effectiveModelInputCapacity,
  estimateModelContext,
  FinalContextBudgetRefusal,
  projectModelContext,
  registerBackgroundContextProjection,
  sameContextBudgetInput,
  verifiedFinalContextRefusal,
} from '../../../src/context-estimate';
import { deliverMcpToolResult } from '../../../src/mcp/result-delivery';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=';
for (const measured of [100, 4000])
  test(`actual final wire uses same settled provider baseline, measured=${measured}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-wire-baseline-')),
      profile = { dataRoot: join(root, 'data'), profile: 'fixture' };
    const store = await openSqliteStore(profile);
    const requests: ModelRequest[] = [];
    let calls = 0,
      projections = 0;
    const unregister = registerBackgroundContextProjection(async (input, priority) => {
      if (priority === 'execution') projections++;
      return computeContextProjection(input);
    });
    const model: ModelAdapter = {
      async *stream(request) {
        requests.push(structuredClone(request));
        if (requests.length <= 1) {
          yield {
            type: 'tool_call',
            id: 'visual-' + requests.length,
            name: 'mcp_capture_fixture',
            arguments: '{}',
          };
          yield {
            type: 'finish',
            reason: 'tool_calls',
            usage: { inputTokens: measured, outputTokens: 1 },
          };
          return;
        }
        yield { type: 'text_delta', text: 'complete' };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 500, outputTokens: 1 } };
      },
    };
    const capabilities = { contextWindowTokens: 6500, maxOutputTokens: 500 };
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      model,
      modelId: 'fixed',
      permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
      resolveRunConfiguration: async () => ({
        model,
        modelId: 'fixed',
        snapshot: { configuration: { models: [{ id: 'fixed', modelCapabilities: capabilities }] } },
        extensions: [
          {
            id: 'fixture.mcp',
            version: '1',
            apiMajor: 1,
            tools: [
              {
                id: 'mcp.fixture.' + 'a'.repeat(32),
                version: '1',
                description: 'capture',
                model: { name: 'mcp_capture_fixture' },
                inputSchema: { type: 'object' },
                async execute(_i, context) {
                  calls++;
                  return deliverMcpToolResult(
                    { content: [{ type: 'image', mimeType: 'image/png', data: png }] },
                    context,
                    'succeeded',
                  );
                },
              },
            ],
          },
        ],
      }),
    });
    try {
      const scope = {
        expectedStoreId: (await store.getMetadata()).storeId,
        sessionId: 's',
        subjectId: 'owner',
      };
      await runtime.createWorkspace({
        expectedStoreId: scope.expectedStoreId,
        id: 'w',
        name: 'fixture',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({
        ...scope,
        commandId: 'create',
        workspaceId: 'w',
        title: 'fixture',
      });
      await runtime.submitCommand({
        ...scope,
        commandId: 'run',
        request: { kind: 'run.start', content: 'Read one screenshot. ' + 'word '.repeat(4100) },
      });
      const c = await runtime.waitForCommand('run', { timeoutMs: 10000 });
      const run = await store.getRun((c.receipt as { runId: string }).runId);
      const limit = effectiveModelInputCapacity(capabilities).usableInputTokens!;
      expect(calls).toBe(1);
      expect(projections).toBe(2); // Exact same preflight/final wire consumes one token projection per attempt.
      expect(run).toBeTruthy();
      const binding = contextBudgetBinding(run!, 'fixed', limit);
      expect(
        contextBudgetBinding({ ...run!, contextSelectionId: 'new-selection' }, 'fixed', limit),
      ).not.toBe(binding);
      expect(contextBudgetBinding(run!, 'other', limit)).not.toBe(binding);
      expect(contextBudgetBinding(run!, 'fixed', limit + 1)).not.toBe(binding);
      if (measured === 100) {
        expect(run?.status).toBe('completed');
        expect(requests).toHaveLength(2);
        expect(estimateModelContext(requests[1]!).estimate.totalInputTokens).toBeGreaterThan(limit);
        const baseline = {
          executionId: requests[0]!.requestId,
          request: requests[0]!,
          inputTokens: measured,
          outputTokens: 1,
        };
        expect(projectModelContext(requests[1]!, baseline).totalInputTokens).toBeLessThan(limit);
        // A genuinely changed input, tool surface or model cannot inherit this measured prefix.
        for (const changed of [
          { ...requests[1]!, modelId: 'other' },
          { ...requests[1]!, tools: [] },
          { ...requests[1]!, messages: requests[1]!.messages.slice(1) },
        ]) {
          expect(projectModelContext(changed, baseline).source).toBe('local_estimate');
          expect(sameContextBudgetInput(requests[1]!, changed)).toBe(false);
        }
      } else {
        expect(run?.status).toBe('failed');
        expect(run?.reason).toBe('compression_insufficient_space');
        expect(requests).toHaveLength(1);
      }
    } finally {
      unregister();
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);

for (const mismatch of ['wire', 'selection'] as const)
  test(`final dispatch recomputes a changed prepared budget: ${mismatch}`, async () => {
    const { UnifiedExecution } = await import('../../../src/execution');
    const { ExecutionResources } = await import('../../../src/execution/resources');
    let providerCalls = 0,
      dispatches = 0,
      projections = 0;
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
        throw Error('must not dispatch');
      },
    } as unknown as ConstructorParameters<typeof UnifiedExecution>[0]['store'];
    const execution = new UnifiedExecution({
      store,
      permissions: { authorize: async () => ({ allowed: true, revision: 'test' }) },
      resources: new ExecutionResources(),
    });
    const run = {
      id: 'r',
      sessionId: 's',
      originCommandId: 'start',
      originStoreId: 'store',
      contextSelectionId: 'current',
      configuration: {},
    } as Parameters<typeof execution.model>[0]['run'];
    const owner = { sessionId: 's', generation: '1', instanceId: 'owner' } as Parameters<
      typeof execution.model
    >[0]['owner'];
    const request: ModelRequest = {
      requestId: 'changed',
      modelId: 'fixed',
      messages: [{ role: 'user', content: 'Exact irreducible user input. '.repeat(1000) }],
      tools: [],
    };
    const unregister = registerBackgroundContextProjection(async (input, priority) => {
      if (priority === 'execution') projections++;
      return computeContextProjection(input);
    });
    const model: ModelAdapter = {
      async *stream() {
        providerCalls++;
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    try {
      await expect(
        execution.model(
          {
            run,
            owner,
            workspaceId: 'w',
            signal: new AbortController().signal,
            contextInputLimit: 1000,
            preparedContextBudget: {
              binding: contextBudgetBinding(
                mismatch === 'selection' ? { ...run, contextSelectionId: 'old' } : run,
                'fixed',
                1000,
              ),
              request:
                mismatch === 'wire'
                  ? { ...request, messages: [{ role: 'user', content: 'short' }] }
                  : request,
              projection: {
                source: 'local_estimate',
                measuredInputTokens: 0,
                estimatedInputTokens: 1,
                totalInputTokens: 1,
              },
            },
          },
          model,
          request,
          'step',
        ),
      ).rejects.toMatchObject({ code: 'compression_insufficient_space' });
      expect(projections).toBe(1);
      expect(dispatches).toBe(0);
      expect(providerCalls).toBe(0);
      expect(result).toMatchObject({
        status: 'failed',
        result: { code: 'compression_insufficient_space', dispatchCommitted: false },
      });
    } finally {
      unregister();
    }
  });

test('local final refusal witness is usable only for its unchanged exact preparation', () => {
  const request: ModelRequest = {
    requestId: 'safe',
    modelId: 'm',
    messages: [{ role: 'user', content: 'goal' }],
    tools: [],
  };
  const run = {
    id: 'run',
    originStoreId: 'store',
    sessionId: 'session',
    contextSelectionId: 'selection',
    configuration: { configuration: { models: [{ id: 'm' }] } },
  } as Parameters<typeof contextBudgetBinding>[0];
  const limit = 500;
  const binding = contextBudgetBinding(run, 'm', limit);
  const prepared = {
    binding,
    request,
    projection: {
      source: 'local_estimate' as const,
      measuredInputTokens: 0,
      estimatedInputTokens: 10,
      totalInputTokens: 10,
    },
  };
  const final = {
    ...prepared,
    projection: { ...prepared.projection, estimatedInputTokens: 600, totalInputTokens: 600 },
  };
  const witness = new FinalContextBudgetRefusal('execution', prepared, final, limit);
  expect(verifiedFinalContextRefusal(witness, run, request, limit)).toBe(final);
  for (const changed of [
    { ...run, id: 'different' },
    { ...run, originStoreId: 'other' },
    { ...run, sessionId: 'other' },
    { ...run, contextSelectionId: 'other' },
    {
      ...run,
      configuration: {
        configuration: { models: [{ id: 'm', modelCapabilities: { contextWindowTokens: 1000 } }] },
      },
    },
  ]) {
    expect(verifiedFinalContextRefusal(witness, changed, request, limit)).toBeUndefined();
  }
  expect(
    verifiedFinalContextRefusal(
      witness,
      run,
      { ...request, messages: [{ role: 'user', content: 'changed' }] },
      limit,
    ),
  ).toBeUndefined();
  expect(verifiedFinalContextRefusal(witness, run, request, limit + 1)).toBeUndefined();
  expect(
    verifiedFinalContextRefusal(
      new FinalContextBudgetRefusal('execution', prepared, prepared, limit),
      run,
      request,
      limit,
    ),
  ).toBeUndefined();
});

test('unretained output usage is not current context input', () => {
  const old: ModelRequest = {
    requestId: 'prior',
    modelId: 'm',
    messages: [{ role: 'user', content: 'goal' }],
    tools: [],
  };
  const baseline = { executionId: 'prior', request: old, inputTokens: 5, outputTokens: 5000 };
  const response = {
    ...old,
    messages: [
      ...old.messages,
      { role: 'assistant' as const, content: 'Finished.', sourceIds: ['prior'] },
    ],
  };
  const forecast = projectModelContext(response, baseline);
  expect(forecast.measuredInputTokens).toBe(5);
  expect(forecast.totalInputTokens).toBeLessThan(1000);
  expect(forecast.totalInputTokens).toBeGreaterThan(5);
});
