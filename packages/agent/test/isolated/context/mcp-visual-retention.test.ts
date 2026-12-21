import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelRequest } from '@kite-ai/ai';
import type { Transport } from '@modelcontextprotocol/client';
import { createArtifactStore } from '../../../src/artifacts';
import { createMcpLifecycle } from '../../../src/mcp';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';

const pageA =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const pageB =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC';
const toolSchema = {
  type: 'object',
  properties: { operation: { type: 'string' } },
  required: ['operation'],
  additionalProperties: false,
};
for (const { contextWindowTokens, multi } of [
  { contextWindowTokens: 64000, multi: false },
  { contextWindowTokens: 256000, multi: false },
  { contextWindowTokens: 45000, multi: true },
])
  test('scoped visual history retains latest and exact artifact reread under capacity ' +
    contextWindowTokens +
    (multi ? ' latest group' : ''), async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-visual-retention-')));
    const profile = { dataRoot: join(root, 'data'), profile: 'owned' };
    const store = await openSqliteStore(profile);
    const artifacts = createArtifactStore({ profile, store });
    const expectedStoreId = (await store.getMetadata()).storeId;
    const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
    const requests: ModelRequest[] = [];
    const actualCalls: { serverId: string; operation: string }[] = [];
    let captures = 0;
    const observationCount = 12,
      latestPage = pageB,
      oldPage = pageA;
    const servers = [
      { id: 'local', transport: { type: 'http' as const, url: 'http://127.0.0.1:9/local' } },
    ];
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
                      ...Array.from(
                        { length: multi && captures === observationCount ? 4 : 1 },
                        () => ({ type: 'image', mimeType: 'image/png', data }),
                      ),
                      {
                        type: 'text',
                        text: `synthetic page ${captures}; click target context only`,
                      },
                    ],
                  };
                } else if (operation === 'navigate')
                  result = {
                    content: [{ type: 'text', text: 'page changed without current observation' }],
                  };
                else result = { content: [{ type: 'text', text: 'action verified' }] };
              }
              queueMicrotask(() =>
                transport.onmessage?.({ jsonrpc: '2.0', id: request.id, result }),
              );
            },
          };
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

    const model: ModelAdapter = {
      async *stream(request) {
        requests.push(structuredClone(request));
        const n = requests.length;
        let name: string | undefined;
        let args: Record<string, unknown> = {};
        if (n === 1) {
          name = 'connect_mcp_server';
          args = { server_id: 'local' };
        } else if (n <= 13) {
          name = request.tools.find(
            (x) => x.id.startsWith('mcp_local_') && x.id.includes('interact'),
          )?.id;
          args = { operation: 'observe' };
        } else if (n === 14 && contextWindowTokens === 64000 && !multi) {
          const note = request.messages.find((m) =>
            m.content.includes('MCP visual history context budget:'),
          );
          expect(note).toBeDefined();
          const match = note!.content.match(/execution_id=([^,]+), artifact_id: ([^.]+)\./);
          expect(match).not.toBeNull();
          name = 'read_mcp_result';
          args = { execution_id: match![1], artifact_id: match![2] };
        }
        if (name) {
          yield { type: 'tool_call', id: 'call-' + n, name, arguments: JSON.stringify(args) };
          yield {
            type: 'finish',
            reason: 'tool_calls',
            usage: { inputTokens: 10000 + n * 100, outputTokens: 10 },
          };
        } else {
          yield { type: 'text_delta', text: 'done' };
          yield { type: 'finish', reason: 'stop', usage: { inputTokens: 12000, outputTokens: 1 } };
        }
      },
    };
    const runtime = createRuntime({
      store,
      artifacts,
      model,
      modelId: 'business',
      extensions: [lifecycle.extension],
      permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
      resolveRunConfiguration: async () => ({
        model,
        modelId: 'business',
        snapshot: {
          configuration: {
            models: [
              { id: 'business', modelCapabilities: { contextWindowTokens, maxOutputTokens: 1024 } },
            ],
          },
        },
        toolIds: ['mcp.connect', 'mcp.result.read'],
        async readStepCapabilities(input) {
          const v = await lifecycle.readStepCapabilities(input);
          return { ...v, toolIds: ['mcp.connect', 'mcp.result.read', ...v.toolIds] };
        },
      }),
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
      const userImage = await runtime.uploadInputImage({
        ...scope,
        id: 'user-image',
        name: 'reference.png',
        mediaType: 'image/png',
        data: pageB,
      });
      await runtime.submitCommand({
        ...scope,
        commandId: 'run',
        request: { kind: 'run.start', content: 'Read screenshots', images: [userImage] },
      });
      await runtime.waitForCommand('run', { timeoutMs: 20000 });
      const images = (r: ModelRequest) =>
        r.messages.filter((m) => m.role === 'tool').flatMap((m) => m.images ?? []);
      expect(
        requests.every((r) =>
          r.messages.some((m) => m.role === 'user' && m.images?.some((i) => i.data === pageB)),
        ),
      ).toBe(true);
      expect(captures).toBe(12);
      expect(images(requests[4]!).length).toBe(3);
      if (multi) {
        const latest = requests
          .at(-1)!
          .messages.filter((m) => m.role === 'tool')
          .at(-1)!;
        expect(latest.images?.length).toBe(4);
        expect(latest.images?.every((image) => image.data === pageB)).toBe(true);
      } else if (contextWindowTokens === 64000) {
        const last = requests.at(-1)!;
        expect(requests.map((r) => images(r).length)).toEqual([
          0, 0, 1, 2, 3, 4, 3, 4, 3, 4, 3, 4, 3, 4, 3,
        ]);
        expect(images(last).length).toBeLessThan(8);
        const reread = (await store.listExecutions(scope.sessionId)).find(
          (e) => e.definitionId === 'mcp.result.read',
        );
        expect(reread?.status).toBe('succeeded');
        const rereadWire = last.messages.find(
          (m) => m.role === 'tool' && m.sourceIds?.includes(reread!.id),
        );
        expect(rereadWire?.images?.[0]?.data).toBe(pageA);
        expect(images(last).some((x) => x.data === pageB)).toBe(true);
        expect(images(last).some((x) => x.data === pageA)).toBe(true);
        expect(
          last.messages.some((m) => m.role === 'tool' && m.images?.length && m.sourceIds?.length),
        ).toBe(true);
        expect(
          requests.some((r) =>
            r.messages.some((m) => m.content.includes('MCP visual history context budget:')),
          ),
        ).toBe(true);
      } else expect(images(requests.at(-1)!).length).toBe(12);
      expect(actualCalls).toHaveLength(12);
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
