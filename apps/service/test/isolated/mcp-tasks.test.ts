import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createMcpLifecycle } from '@kite-ai/agent/mcp';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelRequest } from '@kite-ai/ai';
import { createMcpHttpTransportPort } from '../../src/mcp-http-port';

async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-live-mcp-task-'))),
    profile = { dataRoot: join(root, 'data'), profile: 'new' },
    store = await openSqliteStore(profile),
    storeId = (await store.getMetadata()).storeId;
  await store.createWorkspace({
    expectedStoreId: storeId,
    id: 'w',
    rootUri: pathToFileURL(root).href,
    name: 'fixture',
  });
  for (const sessionId of ['a', 'b'])
    await store.createSession({
      expectedStoreId: storeId,
      commandId: `create-${sessionId}`,
      sessionId,
      workspaceId: 'w',
      subjectId: 'owner',
      title: sessionId,
    });
  const sockets = new Set<Socket>();
  const requests: string[] = [];
  const models: ModelRequest[] = [];
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const rpc = JSON.parse(Buffer.concat(chunks).toString()) as {
      id?: number;
      method: string;
      params?: { taskId: string };
    };
    requests.push(rpc.method);
    if (rpc.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    let result: unknown;
    if (rpc.method === 'server/discover')
      result = {
        resultType: 'complete',
        ttlMs: 0,
        cacheScope: 'private',
        supportedVersions: ['2026-07-28'],
        capabilities: { tools: {} },
      };
    else if (rpc.method === 'tools/list')
      result = {
        tools: [
          {
            name: 'effect',
            description: 'Real task fixture',
            execution: { taskSupport: 'required' },
            inputSchema: { type: 'object', additionalProperties: false },
            outputSchema: {
              type: 'object',
              required: ['value'],
              properties: { value: { type: 'string' } },
              additionalProperties: false,
            },
          },
        ],
      };
    else throw Error('unexpected_rpc');
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: rpc.id,
        result: {
          resultType: 'complete',
          ttlMs: 0,
          cacheScope: 'private',
          ...(result as object),
        },
      }),
    );
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.once('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const transport = {
    type: 'http' as const,
    url: `http://task.invalid:${(server.address() as { port: number }).port}/mcp`,
  };
  const port = createMcpHttpTransportPort({
    servers: [{ id: 'local', url: transport.url }],
    allowLoopbackForTests: true,
    resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
    admit: async () => {},
  });
  const lifecycle = createMcpLifecycle({
    servers: [{ id: 'local', transport }],
    transportPort: port,
  });
  const runtime = createRuntime({
    store,
    extensions: [lifecycle.extension],
    permissions: { authorize: async () => ({ allowed: true, revision: 'explicit-fixture' }) },
    resolveRunConfiguration: async () => {
      let step = 0;
      return {
        modelId: 'fixed',
        toolIds: ['mcp.connect'],
        snapshot: {},
        readStepCapabilities: (context) => lifecycle.readStepCapabilities(context),
        model: {
          async *stream(request: ModelRequest) {
            models.push(structuredClone(request));
            if (step++ === 0) {
              const tool = request.tools.find((t) => t.id.startsWith('mcp_local_'));
              if (tool) {
                yield {
                  type: 'tool_call' as const,
                  id: 'task-call',
                  name: tool.id,
                  arguments: '{}',
                };
                yield {
                  type: 'finish' as const,
                  reason: 'tool_calls' as const,
                  usage: { inputTokens: 0, outputTokens: 0 },
                };
                return;
              }
            }
            yield {
              type: 'finish' as const,
              reason: 'stop' as const,
              usage: { inputTokens: 0, outputTokens: 0 },
            };
          },
        },
      };
    },
  });
  const connect = async (sessionId: string) => {
    const commandId = `connect-${sessionId}`;
    await runtime.submitCommand({
      expectedStoreId: storeId,
      commandId,
      sessionId,
      subjectId: 'owner',
      request: {
        kind: 'extension.invoke',
        extensionId: 'builtin.mcp',
        actionId: 'mcp.connect',
        definitionVersion: '1',
        input: { serverId: 'local', key: commandId },
      },
    });
    return runtime.waitForCommand(commandId, { timeoutMs: 5000 });
  };
  const run = async (sessionId: string, commandId: string) => {
    await runtime.submitCommand({
      expectedStoreId: storeId,
      commandId,
      sessionId,
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'one real task' },
    });
    return runtime.waitForCommand(commandId, { timeoutMs: 5000 });
  };
  return {
    store,
    requests,
    models,
    connect,
    run,
    async close() {
      try {
        await runtime.close();
      } finally {
        await lifecycle.close();
        for (const s of sockets) s.destroy();
        await new Promise<void>((r) => server.close(() => r()));
        await store.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}

test('task-only MCP tools cannot dispatch a remote task or silently become an ordinary call', async () => {
  const f = await fixture();
  try {
    await f.connect('a');
    await f.run('a', 'run-a');
    expect(f.requests).toEqual(['server/discover', 'tools/list']);
    const executions = await f.store.listExecutions('a');
    expect(executions.some((entry) => entry.definitionId?.endsWith('.task'))).toBe(false);
    expect(f.models.length).toBeGreaterThan(0);
    expect(f.models[0]!.tools.some((tool) => tool.id.startsWith('mcp_local_'))).toBe(false);
  } finally {
    await f.close();
  }
});
