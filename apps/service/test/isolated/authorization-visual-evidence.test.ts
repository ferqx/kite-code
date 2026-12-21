import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime, type RuntimeOptions } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createMcpLifecycle } from '@kite-ai/agent/mcp';
import {
  createPermissionCheckContextReader,
  createPermissionPolicy,
} from '@kite-ai/agent/permissions';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { ModelAccessError, type ModelAdapter, type ModelRequest } from '@kite-ai/ai';
import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import type { Transport } from '@modelcontextprotocol/client';
import {
  effectiveModelInputCapacity,
  estimateModelContext,
} from '../../../../packages/agent/src/context-estimate';
import type { AgentRuntime as RuntimeCore } from '../../../../packages/agent/src/runtime/core';

// Distinct original, valid PNG images; same coordinate selects a different fixture page.
const pageA =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const pageB =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC';
const finish = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 100, outputTokens: 10 },
} as const;
const toolSchema = {
  type: 'object',
  properties: { operation: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } },
  required: ['operation'],
  additionalProperties: false,
};
const action = { operation: 'click', x: 0, y: 0 };
async function fixture(
  mode:
    | 'vision'
    | 'text'
    | 'budget'
    | 'deny'
    | 'foreign-source'
    | 'stale'
    | 'history'
    | 'foreign-session'
    | 'fallback'
    | 'unseen'
    | 'reconnect'
    | 'sdk'
    | 'sdk-text',
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-approval-visual-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'owned' };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
  const artifacts = createArtifactStore({ profile, store });
  const requests: ModelRequest[] = [],
    reviews: ModelRequest[] = [];
  const actualCalls: { serverId: string; operation: string }[] = [];
  let captures = 0;
  const observationCount = mode === 'history' ? 12 : mode === 'unseen' ? 1 : 2;
  const latestPage = mode === 'deny' ? pageA : pageB;
  const oldPage = mode === 'deny' ? pageB : pageA;
  let localTransport: Transport | undefined;
  const servers = ['local', 'foreign'].map((id) => ({
    id,
    transport: { type: 'http' as const, url: `http://127.0.0.1:9/${id}` },
  }));
  const lifecycle = createMcpLifecycle({
    servers,
    transportPort: {
      async open(binding) {
        const stopped = Promise.withResolvers<{ supervision: 'ended' }>();
        const transport: Transport = {
          async start() {},
          async close() {
            transport.onclose?.();
            stopped.resolve({ supervision: 'ended' });
          },
          async send(request) {
            if (!('method' in request) || !('id' in request)) return;
            if (request.method === 'server/discover') {
              queueMicrotask(() =>
                transport.onmessage?.({
                  jsonrpc: '2.0',
                  id: request.id,
                  error: { code: -32601, message: 'Method not found' },
                }),
              );
              return;
            }
            let result: Record<string, unknown>;
            if (request.method === 'initialize')
              result = {
                protocolVersion: '2024-11-05',
                serverInfo: { name: binding.serverId, version: '1' },
                capabilities: { tools: {} },
              };
            else if (request.method === 'tools/list')
              result = {
                tools: [
                  {
                    name: 'interact',
                    description: 'Synthetic application observation or action',
                    inputSchema: toolSchema,
                  },
                ],
              };
            else {
              expect(request.method).toBe('tools/call');
              const operation = (request.params as { arguments: { operation: string } }).arguments
                .operation;
              actualCalls.push({ serverId: binding.serverId, operation });
              if (operation === 'observe') {
                captures++;
                const data = captures === observationCount ? latestPage : oldPage;
                result = {
                  content: [
                    { type: 'image', mimeType: 'image/png', data },
                    { type: 'text', text: `synthetic page ${captures}; click target context only` },
                  ],
                };
              } else if (operation === 'navigate')
                result = {
                  content: [{ type: 'text', text: 'page changed without current observation' }],
                };
              else result = { content: [{ type: 'text', text: 'action verified' }] };
            }
            queueMicrotask(() => transport.onmessage?.({ jsonrpc: '2.0', id: request.id, result }));
          },
        };
        if (binding.serverId === 'local') localTransport = transport;
        return {
          transport,
          stopped: stopped.promise,
          async stop() {
            await transport.close();
            return { status: 'stopped' };
          },
        };
      },
    },
  });
  const actionServer = mode === 'foreign-source' ? 'foreign' : 'local';
  const steps: { server: string; operation: string }[] = [
    { server: 'local', operation: 'connect' },
    ...(actionServer === 'foreign' ? [{ server: 'foreign', operation: 'connect' }] : []),
    ...Array.from({ length: mode === 'unseen' ? 0 : observationCount }, () => ({
      server: 'local',
      operation: 'observe',
    })),
    ...(mode === 'reconnect'
      ? [
          { server: 'local', operation: 'reconnect' },
          { server: 'local', operation: 'connect' },
        ]
      : []),
    ...(mode === 'stale' ? [{ server: 'local', operation: 'navigate' }] : []),
    { server: actionServer, operation: 'click' },
  ];
  let activeSteps = steps,
    offset = 0;
  if (mode === 'foreign-session') activeSteps = steps.slice(0, -1);
  const model: ModelAdapter = {
    async *stream(request) {
      const step = activeSteps[requests.length - offset];
      requests.push(structuredClone(request));
      if (!step) {
        yield { type: 'text_delta', text: 'done' };
        yield finish;
        return;
      }
      if (step.operation === 'reconnect') {
        await localTransport!.close();
        const deadline = Date.now() + 3000;
        for (;;) {
          const original = (await store.listExecutions('s')).find(
            (e) => e.definitionId === 'mcp.connection.local',
          );
          if (
            original &&
            ['failed', 'cancelled', 'succeeded', 'outcome_unknown'].includes(original.status)
          )
            break;
          if (Date.now() > deadline) throw Error('fixture_disconnect_deadline');
          await Bun.sleep(10);
        }
      }
      const tool =
        step.operation === 'connect' || step.operation === 'reconnect'
          ? 'connect_mcp_server'
          : request.tools.find(
              (x) => x.id.startsWith(`mcp_${step.server}_`) && x.id.includes('interact'),
            )?.id;
      expect(tool).toBeDefined();
      const args =
        step.operation === 'connect' || step.operation === 'reconnect'
          ? { server_id: step.server }
          : step.operation === 'click'
            ? action
            : { operation: step.operation };
      if (mode === 'unseen' && step.operation === 'click')
        yield {
          type: 'tool_call',
          id: 'sibling-observe',
          name: tool!,
          arguments: JSON.stringify({ operation: 'observe' }),
        };
      yield {
        type: 'tool_call',
        id: `call-${requests.length}`,
        name: tool!,
        arguments: JSON.stringify(args),
      };
      yield { ...finish, reason: 'tool_calls' };
    },
  };
  const wires: Record<string, unknown>[] = [];
  const sdkChecker = createSdkModelAdapter({
    models: new Map([
      [
        'reviewer',
        createCompatibleModelBinding({
          baseURL: 'http://127.0.0.1:9/v1',
          modelId: 'reviewer',
          fetch: Object.assign(
            async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
              const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
              wires.push(body);
              const chunk = {
                id: 'review',
                object: 'chat.completion.chunk',
                created: 1,
                model: 'reviewer',
                choices: [
                  {
                    index: 0,
                    delta: {
                      content: JSON.stringify({
                        decision: 'approve_once',
                        reason: 'synthetic SDK wire decision',
                      }),
                    },
                    finish_reason: null,
                  },
                ],
              };
              const end = { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
              return new Response(
                `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`,
                { headers: { 'content-type': 'text/event-stream' } },
              );
            },
            { preconnect(_url: string | URL) {} },
          ),
        }),
      ],
    ]),
  });
  const checker: ModelAdapter = {
    async *stream(request, options) {
      reviews.push(structuredClone(request));
      if (mode === 'sdk' || mode === 'sdk-text') {
        yield* sdkChecker.stream(request, options);
        return;
      }
      if (mode === 'fallback') throw new ModelAccessError(402);
      yield {
        type: 'text_delta',
        text: JSON.stringify({
          decision: mode === 'deny' ? 'reject' : 'approve_once',
          reason: 'synthetic exact target decision',
        }),
      };
      yield finish;
    },
  };
  const fallbackRequests: ModelRequest[] = [];
  const fallbackModel: ModelAdapter = {
    async *stream(request) {
      fallbackRequests.push(structuredClone(request));
      yield {
        type: 'text_delta',
        text: JSON.stringify({ decision: 'approve_once', reason: 'synthetic fallback scope' }),
      };
      yield finish;
    },
  };
  const binding = {
    id: 'builtin.auto',
    version: '1',
    modelId: 'reviewer',
    model: checker,
    ...(mode === 'fallback'
      ? { sessionFallback: { modelId: 'business', model: fallbackModel } }
      : {}),
    ...(mode === 'text' || mode === 'sdk-text'
      ? {}
      : {
          visualEvidence: {
            contextWindowTokens: mode === 'budget' ? 5600 : 128000,
            maxOutputTokens: 256,
          },
        }),
  } as RuntimeOptions['authorizationCheck'];
  let runtime!: ReturnType<typeof createRuntime>;
  // The real permission policy and context reader create the same auto-check
  // contract used by the Service, not a mock review-request projection.
  const permissions = createPermissionPolicy({
    readPolicy(request) {
      return {
        mode: 'auto',
        workspaceTrust: true,
        revision: 'fixture',
        allowed: [
          {
            kind: request.kind,
            definitionId: request.definitionId,
            definitionVersion: request.definitionVersion,
          },
        ],
      };
    },
    describeCapability(request) {
      const input = request.input as { operation?: string };
      const isAction = request.kind === 'tool' && input?.operation === 'click';
      return {
        kind: request.kind,
        definitionId: request.definitionId,
        definitionVersion: request.definitionVersion,
        revision: 'fixture',
        hardAllowed: true,
        safeRead: !isAction,
        effects: isAction ? ['external'] : ['read'],
        ...(!isAction ? { autoReview: 'none' as const } : {}),
      };
    },
    readCheckContext(request) {
      return createPermissionCheckContextReader({
        readRuntime: () => runtime,
        subjectId: 'owner',
        originStoreId: expectedStoreId,
        markdown: true,
      })(request);
    },
  });
  const runConfiguration = async () => ({
    model,
    modelId: 'business',
    snapshot: {},
    authorizationCheck: binding,
    toolIds: ['mcp.connect'],
    async readStepCapabilities(input: Parameters<typeof lifecycle.readStepCapabilities>[0]) {
      const value = await lifecycle.readStepCapabilities(input);
      return { ...value, toolIds: ['mcp.connect', ...value.toolIds] };
    },
  });
  runtime = createRuntime({
    store,
    artifacts,
    model,
    modelId: 'business',
    authorizationCheck: binding,
    extensions: [lifecycle.extension],
    permissions,
    resolveRunConfiguration: runConfiguration,
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'fixture',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...scope,
      workspaceId: 'w',
      commandId: 'create',
      title: 'fixture',
    });
    if (mode === 'foreign-session') {
      const foreignScope = { ...scope, sessionId: 'other' };
      await runtime.createSession({
        ...foreignScope,
        workspaceId: 'w',
        commandId: 'create-other',
        title: 'other',
      });
      await runtime.submitCommand({
        ...foreignScope,
        commandId: 'foreign-work',
        request: { kind: 'run.start', content: 'Observe unrelated synthetic page only.' },
      });
      expect((await runtime.waitForCommand('foreign-work', { timeoutMs: 10000 })).status).toBe(
        'applied',
      );
      expect(
        requests.some((r) => r.messages.some((m) => m.images?.some((i) => i.data === pageB))),
      ).toBe(true);
      offset = requests.length;
      activeSteps = [
        { server: 'local', operation: 'connect' },
        { server: 'local', operation: 'click' },
      ];
    }
    await runtime.submitCommand({
      ...scope,
      commandId: 'work',
      request: {
        kind: 'run.start',
        content: 'Inspect the synthetic test page, then click its approved local target.',
      },
    });
    const settlement = await runtime.waitForCommand('work', { timeoutMs: 10000 });
    const executions = await store.listExecutions('s');
    const originalReview = await (runtime as RuntimeCore).readOriginalModelInput({
      ...scope,
      executionId: reviews[0]!.requestId,
    });
    const issuing = requests[offset + activeSteps.length - 1]!;
    const originalIssuing = await (runtime as RuntimeCore).readOriginalModelInput({
      ...scope,
      executionId: issuing.requestId,
    });
    const lastImageMessage = [...originalIssuing.request.messages]
      .reverse()
      .find((m) => m.images?.some((i) => i.data === latestPage));
    const visualSourceId = lastImageMessage?.sourceIds?.[0];
    const visualSource = visualSourceId ? await store.getExecution(visualSourceId) : undefined;
    const visualRef = (
      visualSource?.result as
        | { modelImages?: { id: string; scope: { kind: 'execution'; id: string } }[] }
        | undefined
    )?.modelImages?.[0];
    const visualArtifact = visualRef
      ? await store.getArtifactReference({ ...scope, refId: visualRef.id, scope: visualRef.scope })
      : undefined;
    return {
      wires,
      fallbackRequests,
      visualSourceId,
      visualSource,
      visualRef,
      visualArtifact,
      requests,
      reviews,
      actualCalls,
      executions,
      settlement,
      originalReview,
      originalIssuing,
      issuing,
      latestPage,
      oldPage,
    };
  } finally {
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

for (const mode of [
  'vision',
  'text',
  'budget',
  'deny',
  'foreign-source',
  'stale',
  'history',
  'foreign-session',
  'fallback',
  'unseen',
  'reconnect',
  'sdk',
  'sdk-text',
] as const)
  test(`native MCP action review is scoped to actual issuing Model visual input: ${mode}`, async () => {
    const result = await fixture(mode);
    expect(result.settlement.status).toBe('applied');
    expect(result.reviews).toHaveLength(1);
    const review = result.reviews[0]!;
    const images = review.messages.flatMap((m) => m.images ?? []);
    expect(result.actualCalls.filter((c) => c.operation === 'observe')).toHaveLength(
      mode === 'history' ? 12 : mode === 'unseen' ? 1 : 2,
    );
    expect(result.actualCalls.filter((c) => c.operation === 'click')).toHaveLength(
      mode === 'deny' ? 0 : 1,
    );
    expect(
      result.issuing.messages.some((m) => m.images?.some((x) => x.data === result.latestPage)),
    ).toBe(mode !== 'foreign-session' && mode !== 'unseen');
    expect(result.originalIssuing.request.requestId).toBe(result.issuing.requestId);
    expect(result.originalIssuing.request.messages.flatMap((m) => m.images ?? [])).toEqual(
      result.issuing.messages.flatMap((m) => m.images ?? []),
    );
    expect(result.originalReview.request).toEqual(review);
    expect(result.fallbackRequests).toHaveLength(mode === 'fallback' ? 1 : 0);
    if (mode === 'fallback')
      expect(result.fallbackRequests[0]!.messages.flatMap((m) => m.images ?? [])).toEqual([]);
    if (mode === 'unseen')
      expect(
        result.executions.find((e) => (e.input as { operation?: string })?.operation === 'observe')
          ?.status,
      ).toBe('succeeded');
    if (mode === 'reconnect')
      expect(
        result.executions.filter((e) => e.definitionId === 'mcp.connection.local'),
      ).toHaveLength(2);
    expect(result.wires).toHaveLength(mode === 'sdk' || mode === 'sdk-text' ? 1 : 0);
    if (mode === 'sdk' || mode === 'sdk-text') {
      const wire = result.wires[0]!;
      const messages = wire.messages as {
        content?: string | { type: string; image_url?: { url: string }; text?: string }[];
      }[];
      const nativeImages = messages.flatMap((m) =>
        Array.isArray(m.content)
          ? m.content.filter((p) => p.type === 'image_url').map((p) => p.image_url?.url)
          : [],
      );
      expect(nativeImages).toEqual(
        mode === 'sdk' ? [`data:image/png;base64,${result.latestPage}`] : [],
      );
      expect(JSON.stringify(wire).split(result.latestPage)).toHaveLength(mode === 'sdk' ? 2 : 1);
      expect(JSON.stringify(wire)).not.toContain(result.oldPage);
    }
    expect(result.originalReview.bodyHash).toMatch(/^[a-f0-9]{64}$/);
    const effect = result.executions.find(
      (e) => e.kind === 'tool' && (e.input as { operation?: string })?.operation === 'click',
    )!;
    expect(effect.authorization?.dispatched).toBe(mode !== 'deny');
    expect(images.map((x) => x.data)).toEqual(
      ['vision', 'deny', 'history', 'sdk'].includes(mode) ? [result.latestPage] : [],
    );
    const reviewText = review.messages.map((x) => x.content).join('\n');
    if (mode === 'budget') {
      const capacity = effectiveModelInputCapacity({ contextWindowTokens: 5600 }, 256)
        .usableInputTokens!;
      expect(estimateModelContext(review).estimate.totalInputTokens).toBeLessThanOrEqual(capacity);
      expect(reviewText).toContain('context budget');
    }
    if (mode === 'text' || mode === 'fallback' || mode === 'sdk-text')
      expect(reviewText).toContain('no image was sent');
    if (mode === 'reconnect') expect(reviewText).toContain('connection generation');
    if (mode === 'stale') expect(reviewText).toContain('No single current visual observation');
    if (mode === 'foreign-source' || mode === 'foreign-session')
      expect(reviewText).toContain('No directly related observation');
    if (['vision', 'deny', 'history', 'sdk'].includes(mode)) {
      expect(result.visualSource?.sessionId).toBe(effect.sessionId);
      expect(result.visualSource?.runId).toBe(effect.runId);
      expect(result.visualSource?.originStoreId).toBe(effect.originStoreId);
      expect(result.visualRef?.scope).toEqual({ kind: 'execution', id: result.visualSourceId! });
      expect(result.visualArtifact?.hash).toBe(
        createHash('sha256').update(Buffer.from(result.latestPage, 'base64')).digest('hex'),
      );
      expect(reviewText).toContain(result.visualSourceId!);
      expect(reviewText).toContain('1 × 1');
    }
    expect(review.messages.map((x) => x.content).join('\n')).not.toContain(pageA);
    expect(review.messages.map((x) => x.content).join('\n')).not.toContain(pageB);
    expect(review.messages.map((x) => x.content).join('\n')).toContain(
      'Inspect the synthetic test page',
    );
  }, 15000);
