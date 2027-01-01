import { expect, test } from 'bun:test';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { createMcpAdapter } from '../../../src/mcp';

for (const mixed of [false, true])
  test('task-only members are isolated from callable peers, mixed=' + mixed, async () => {
    const [client, server] = InMemoryTransport.createLinkedPair();
    const wire: string[] = [];
    server.onmessage = (message) => {
      if (!('method' in message) || !('id' in message)) return;
      wire.push(message.method);
      const data =
        message.method === 'server/discover'
          ? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }
          : {
              tools: [
                {
                  name: 'effect',
                  execution: { taskSupport: 'required' },
                  inputSchema: { type: 'object' },
                },
                ...(mixed
                  ? ['read_a', 'read_b'].map((name) => ({
                      name,
                      inputSchema: { type: 'object', $id: 'https://example.test/same' },
                    }))
                  : []),
              ],
            };
      void server.send({
        jsonrpc: '2.0',
        id: message.id!,
        result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...data },
      });
    };
    await server.start();
    const adapter = createMcpAdapter({
      id: 'fixture',
      transport: { type: 'http', url: 'http://unused.invalid/mcp' },
      createTransport: async () => client,
    });
    const scope = adapter.scope('owned');
    try {
      if (mixed) {
        const tools = await scope.snapshotTools();
        expect(tools).toHaveLength(2);
        expect(tools.map((t) => t.description)).toEqual([
          'External MCP tool: read_a',
          'External MCP tool: read_b',
        ]);
        expect(scope.getCachedTools()).toEqual(tools);
      } else {
        await expect(scope.snapshotTools()).rejects.toThrow('mcp_task_unsupported');
        expect(scope.getCachedTools()).toEqual([]);
      }
      expect(wire).toEqual(['server/discover', 'tools/list']);
    } finally {
      await scope.release();
      await adapter.close();
      await server.close();
    }
  });
