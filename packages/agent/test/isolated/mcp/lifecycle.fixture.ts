import { expect } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createArtifactStore } from '../../../src/artifacts';
import {
  createMcpAdapter,
  createMcpLifecycle,
  type McpAdapterError,
  type McpLifecycleTransportPort,
  type McpManagedPublicationSource,
} from '../../../src/mcp';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';
export async function fixture(
  withPort = true,
  beforeOpen?: () => Promise<void>,
  ownedObservation = false,
  options: {
    readyTimeoutMs?: number;
    jobApproval?: boolean;
    scopedSource?: boolean;
    awaitOpening?: (signal: AbortSignal) => Promise<void>;
    sharePlugin?: boolean;
    managedPublicationSources?: Readonly<Record<string, McpManagedPublicationSource>>;
    beforeToolReply?: () => Promise<void>;
    beforeStart?: () => Promise<void>;
    readStartupFailure?: () => McpAdapterError | undefined;
    draft2020Tool?: boolean;
    resultFixture?: { content: unknown[] };
    scopedStdio?: {
      startupTimeoutMs: number;
      rpcTimeoutMs: number;
      initializeDelayMs: number;
      toolDelayMs: number;
    };
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-mcp-lifecycle-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'new' };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  let opens = 0,
    connections = 0,
    calls = 0;
  const modelRequests: Record<string, unknown>[] = [];
  const stops: string[] = [];
  let confirmStop = true;
  let rejectInitialize = false;
  const network = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const rpc = (await request.json()) as { id?: number | string; method: string };
      if (rpc.id === undefined) return new Response(null, { status: 202 });
      let result: unknown;
      if (rpc.method === 'server/discover') {
        connections++;
        if (options.scopedStdio) await Bun.sleep(options.scopedStdio.initializeDelayMs);
        if (rejectInitialize)
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            error: { code: -32000, message: 'owned initialize failure' },
          });
        result = {
          supportedVersions: ['2026-07-28'],
          serverInfo: { name: 'local', version: '1' },
          capabilities: { tools: {} },
        };
      } else if (rpc.method === 'tools/list')
        result = {
          tools: [
            {
              name: 'effect',
              description: 'Harmless local result',
              inputSchema: options.draft2020Tool
                ? {
                    $schema: 'https://json-schema.org/draft/2020-12/schema',
                    type: 'object',
                    properties: { target: { type: 'string' }, receipt: { type: 'string' } },
                    dependentRequired: { target: ['receipt'] },
                    additionalProperties: false,
                  }
                : { type: 'object' },
            },
          ],
        };
      else {
        calls++;
        await options.beforeToolReply?.();
        if (options.scopedStdio) await Bun.sleep(options.scopedStdio.toolDelayMs);
        result = options.resultFixture ?? {
          content: [{ type: 'text', text: 'actual remote result' }],
        };
      }
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...(result as object) },
      });
    },
  });
  let connectionStore = store;
  const port: McpLifecycleTransportPort = {
    async open(binding) {
      opens++;
      const execution = await connectionStore.getExecution(binding.executionId);
      expect(execution?.kind).toBe('job');
      expect(execution?.status).toBe('dispatching');
      const command = await connectionStore.getCommand(execution!.originCommandId);
      expect((command!.receipt as { executionId: string }).executionId).toBe(binding.executionId);
      await beforeOpen?.();
      let ended!: (value: { supervision: 'ended' }) => void;
      const stopped = new Promise<{ supervision: 'ended' }>((resolve) => {
        ended = resolve;
      });
      const transport = new StreamableHTTPClientTransport(network.url);
      const close = transport.close.bind(transport);
      transport.close = async () => {
        await close();
        ended({ supervision: 'ended' });
      };
      return {
        transport,
        stopped,
        readStartupFailure: options.readStartupFailure,
        ...(ownedObservation
          ? {
              // Exercise the stdio producer's closed observation shape; this HTTP
              // fixture and null process entries do not qualify native supervision.
              readProcessEvidence: () => ({
                version: 2 as const,
                coverage: 'mcp-owned-coalition' as const,
                binding: {
                  originalStoreId: binding.originalStoreId,
                  sessionId: binding.sessionId,
                  executionId: binding.executionId,
                  serverId: binding.serverId,
                  scopeId: binding.scopeId,
                  configDigest: binding.configDigest,
                },
                ownerPid: process.pid,
                broker: null,
                guardian: null,
                server: null,
                coalition: null,
              }),
            }
          : {}),
        async stop() {
          stops.push(binding.sessionId);
          if (!confirmStop) return { status: 'unknown' };
          await transport.close();
          return { status: 'stopped' };
        },
      };
    },
  };
  const servers = [{ id: 'local', transport: { type: 'http' as const, url: network.url.href } }];
  const selectedSources = new Map([
    [
      'local',
      {
        rawEntryDigest: 'e'.repeat(64),
        configDigest: createMcpAdapter(servers[0]!).getCatalogue().configDigest,
      },
    ],
  ]);
  const lifecycle = createMcpLifecycle({
    servers: options.scopedSource ? [] : servers,
    ...(withPort ? { transportPort: port } : {}),
    readyTimeoutMs: options.readyTimeoutMs,
    ...(options.scopedSource
      ? {
          scopedSources: {
            async resolve({ sessionId }) {
              return {
                server: options.scopedStdio
                  ? {
                      id: 'local',
                      transport: {
                        type: 'stdio',
                        command: process.execPath,
                        args: [],
                        cwd: root,
                        env: {},
                      },
                      limits: { timeoutMs: options.scopedStdio.rpcTimeoutMs },
                    }
                  : servers[0]!,
                captureDigest: 'a'.repeat(64),
                awaitOpening: options.awaitOpening,
                managedSourceDigest: options.sharePlugin ? 'e'.repeat(64) : undefined,
                managedPublicationSource: options.managedPublicationSources?.[sessionId],
                transportPort: port,
                startupTimeoutMs: options.scopedStdio?.startupTimeoutMs,
                assertFresh({ signal }: { signal: AbortSignal }) {
                  signal.throwIfAborted();
                },
              };
            },
          },
        }
      : {}),
  });
  if (options.beforeStart) {
    const job = lifecycle.extension.jobs![0]!;
    const start = job.start;
    job.start = async (input, context) => {
      await options.beforeStart!();
      return start(input, context);
    };
  }
  const steps = new Map<string, number>();
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      modelRequests.push(body);
      const text = JSON.stringify(body.messages);
      const route = text.includes('use-b')
        ? 'use-b'
        : text.includes('connect-b')
          ? 'connect-b'
          : 'connect-a';
      const step = steps.get(route) ?? 0;
      steps.set(route, step + 1);
      const tools = body.tools as { function: { name: string } }[];
      const remote = tools.find((tool) => tool.function.name.startsWith('mcp_local_'))?.function
        .name;
      const priorResult =
        options.resultFixture && step === 2
          ? (await store.listExecutions('a')).find(
              (item) => item.definitionId.startsWith('mcp.local.') && item.status === 'succeeded',
            )
          : undefined;
      const artifactId = (
        priorResult?.result as { details?: { bodyArtifactId?: string } } | undefined
      )?.details?.bodyArtifactId;
      const tool =
        artifactId && priorResult
          ? {
              name: 'read_mcp_result',
              input: { execution_id: priorResult.id, artifact_id: artifactId, offset: 500000 },
            }
          : step === 0 && route !== 'use-b'
            ? { name: 'connect_mcp_server', input: { server_id: 'local' } }
            : (options.draft2020Tool && step === 2) ||
                (step === 1 && route !== 'use-b') ||
                (step === 0 && route === 'use-b')
              ? remote
                ? {
                    name: remote,
                    input: options.draft2020Tool
                      ? { target: 'fixture', ...(step === 2 ? { receipt: 'confirmed' } : {}) }
                      : {},
                  }
                : null
              : null;
      const chunk = {
        id: 'local',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'local',
        choices: [
          {
            index: 0,
            delta: tool
              ? {
                  tool_calls: [
                    {
                      index: 0,
                      id: `call-${modelRequests.length}`,
                      type: 'function',
                      function: { name: tool.name, arguments: JSON.stringify(tool.input) },
                    },
                  ],
                }
              : { content: 'done' },
            finish_reason: null,
          },
        ],
      };
      const finish = {
        ...chunk,
        choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }],
      };
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const model = createSdkModelAdapter({
    models: new Map([
      [
        'local',
        createCompatibleModelBinding({ baseURL: `${provider.url.href}v1`, modelId: 'local' }),
      ],
    ]),
  });
  const runtime = createRuntime({
    store,
    ...(options.resultFixture ? { artifacts: createArtifactStore({ profile, store }) } : {}),
    model,
    modelId: 'local',
    extensions: [lifecycle.extension],
    permissions: {
      async authorize(request) {
        const remoteApproval =
          options.draft2020Tool &&
          request.kind === 'tool' &&
          request.definitionId.startsWith('mcp.local.');
        const approval =
          remoteApproval ||
          (options.jobApproval &&
            ['mcp.source.connection', 'mcp.connection.local'].includes(request.definitionId));
        return {
          allowed: !approval,
          revision: 'explicit-local-fixture',
          ...(approval
            ? {
                approval: {
                  request: {
                    title: remoteApproval ? 'Owned Tool approval' : 'Owned connection approval',
                  },
                },
              }
            : {}),
        };
      },
    },
    resolveRunConfiguration: async () => ({
      model,
      modelId: 'local',
      toolIds: ['mcp.connect', ...(options.resultFixture ? ['mcp.result.read'] : [])],
      snapshot: {},
      readStepCapabilities: async (input) => {
        const value = await lifecycle.readStepCapabilities(
          options.sharePlugin
            ? {
                ...input,
                selectedServerIds: ['local'],
                selectedSources,
              }
            : input,
        );
        return {
          ...value,
          toolIds: [
            'mcp.connect',
            ...(options.resultFixture ? ['mcp.result.read'] : []),
            ...value.toolIds,
          ],
        };
      },
    }),
  });
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'private',
    rootUri: pathToFileURL(root).href,
  });
  for (const sessionId of ['a', 'b'])
    await runtime.createSession({
      expectedStoreId,
      commandId: `create-${sessionId}`,
      sessionId,
      workspaceId: 'w',
      title: sessionId,
      subjectId: 'user',
    });
  return {
    root,
    profile,
    store,
    runtime,
    lifecycle,
    servers,
    port,
    useConnectionStore(next: typeof store) {
      connectionStore = next;
    },
    expectedStoreId,
    modelRequests,
    selectedSources,
    stops,
    rejectInitialize(value: boolean) {
      rejectInitialize = value;
    },
    get confirmStop() {
      return confirmStop;
    },
    set confirmStop(value: boolean) {
      confirmStop = value;
    },
    get opens() {
      return opens;
    },
    get connections() {
      return connections;
    },
    get calls() {
      return calls;
    },
    async run(sessionId: string, commandId: string, content = `New task: ${commandId}`) {
      await runtime.submitCommand({
        expectedStoreId,
        sessionId,
        subjectId: 'user',
        commandId,
        request: { kind: 'run.start', content },
      });
      return runtime.waitForCommand(commandId, { timeoutMs: 5000 });
    },
    async close() {
      try {
        await runtime.close();
      } finally {
        await lifecycle.close();
        provider.stop(true);
        network.stop(true);
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
}
