import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel } from '@kite-ai/ai';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { defineExtension } from '../../../src/extensions';
import { createMcpAdapter } from '../../../src/mcp';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';

const remoteReason = 'The requested dataset does not exist; choose an existing dataset.';
async function fixture() {
  const [client, server] = InMemoryTransport.createLinkedPair();
  let calls = 0;
  server.onmessage = async (message) => {
    if (!('method' in message) || !('id' in message)) return;
    let result: object;
    if (message.method === 'server/discover')
      result = {
        supportedVersions: ['2026-07-28'],
        capabilities: { tools: {} },
        serverInfo: { name: 'feedback fixture', version: '1' },
      };
    else if (message.method === 'tools/list')
      result = {
        tools: [
          {
            name: 'query_dataset',
            description: 'Read one dataset.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          },
        ],
      };
    else if (message.method === 'tools/call') {
      calls++;
      result = {
        isError: true,
        content: [],
        structuredContent: { error: { code: 'dataset_missing', message: remoteReason } },
      };
    } else throw Error('unexpected_fixture_rpc');
    void server.send({
      jsonrpc: '2.0',
      id: message.id!,
      result: {
        resultType: 'complete',
        ttlMs: 0,
        cacheScope: 'private',
        ...(result as Record<string, unknown>),
      },
    });
  };
  await server.start();
  const adapter = createMcpAdapter({
    id: 'feedback',
    transport: { type: 'http', url: 'http://protocol-only.invalid/mcp' },
    createTransport: async () => client,
  });
  const scope = adapter.scope('s');
  const tool = (await scope.snapshotTools())[0]!;
  return {
    tool,
    get calls() {
      return calls;
    },
    close: async () => {
      await adapter.close();
      await server.close();
    },
  };
}

test('remote structured MCP failure reaches the next actual Model with exact call and source provenance', async () => {
  const f = await fixture();
  const root = mkdtempSync(join(tmpdir(), 'kite-mcp-feedback-'));
  let runtime: ReturnType<typeof createRuntime> | undefined;
  try {
    const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'fixture' });
    const model = createFixedModel([
      [
        { type: 'tool_call', id: 'original-call', name: f.tool.model!.name, arguments: '{}' },
        { type: 'finish', reason: 'tool_calls', usage: { inputTokens: 0, outputTokens: 0 } },
      ],
      [{ type: 'finish', reason: 'stop', usage: { inputTokens: 0, outputTokens: 0 } }],
    ]);
    runtime = createRuntime({
      store,
      model,
      extensions: [
        defineExtension({ id: 'fixture.mcp', version: '1', apiMajor: 1, tools: [f.tool] }),
      ],
      permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
    });
    const expectedStoreId = (await store.getMetadata()).storeId;
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'fixture',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      expectedStoreId,
      commandId: 'session',
      sessionId: 's',
      workspaceId: 'w',
      subjectId: 'owner',
      title: 'fixture',
    });
    await runtime.submitCommand({
      expectedStoreId,
      commandId: 'work',
      sessionId: 's',
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'Read the requested dataset once.' },
    });
    await runtime.waitForCommand('work');
    const execution = (await store.listExecutions('s')).find((entry) => entry.kind === 'tool')!;
    expect(execution.status).toBe('failed');
    expect(model.requests).toHaveLength(2);
    const feedback = model.requests[1]!.messages.find((message) => message.role === 'tool')!;
    expect(feedback).toMatchObject({ toolCallId: 'original-call', sourceIds: [execution.id] });
    expect(feedback.content).toContain((execution.result as { content: string }).content);
    expect(feedback.content).toContain('The operation failed.');
    expect(feedback.content).toContain(remoteReason);
    expect(feedback.content).toContain('"structuredContent":{"error":{"code":"dataset_missing"');
    expect(feedback.content).toContain('remote MCP tool reported a failure');
    expect(feedback.content).toContain('does not prove earlier effects were rolled back');
    expect(f.calls).toBe(1);
  } finally {
    await runtime?.close();
    await f.close();
    rmSync(root, { recursive: true, force: true });
  }
});
