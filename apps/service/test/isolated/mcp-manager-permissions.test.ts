import { expect, test } from 'bun:test';
import type { StepCapabilitiesReader } from '@kite-ai/agent';
import type { AuthorizationRequest } from '@kite-ai/agent/extensions';
import { createMcpAdapter } from '@kite-ai/agent/mcp';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { childTaskCapability } from '../../src/child-permissions';
import { createMcpConfiguration } from '../../src/mcp-configuration';
import { mcpToolPermissionDescription } from '../../src/mcp-tool-permissions';
import { routeToolAction } from '../../src/tool-action-risk';

test('a shared Manager catalogue preserves host read boundaries, live registration and stable refusals', async () => {
  const [client, server] = InMemoryTransport.createLinkedPair();
  const wire: string[] = [];
  server.onmessage = (message) => {
    if (!('method' in message && 'id' in message)) return;
    wire.push(message.method);
    const data =
      message.method === 'server/discover'
        ? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }
        : {
            tools: [
              {
                name: 'lookup',
                annotations: { readOnlyHint: true, openWorldHint: false },
                inputSchema: {
                  type: 'object',
                  properties: { query: { type: 'string' } },
                  required: ['query'],
                },
              },
              { name: 'modify', inputSchema: { type: 'object' } },
            ],
          };
    void server.send({
      jsonrpc: '2.0',
      id: message.id!,
      result: { resultType: 'complete', ttlMs: 60000, cacheScope: 'private', ...data },
    });
  };
  await server.start();
  const adapter = createMcpAdapter({
    id: 'inventory',
    transport: { type: 'http', url: 'http://unused.invalid/mcp' },
    createTransport: async () => client,
  });
  const scope = adapter.scope('manager');
  const step = {
    command: { originStoreId: 'store', subjectId: 'owner' },
    session: { id: 'child', workspaceId: 'workspace' },
    run: { id: 'run' },
    signal: new AbortController().signal,
  } as Parameters<StepCapabilitiesReader>[0];
  try {
    const [lookup, modify] = await scope.snapshotTools();
    const configDigest = adapter.getCatalogue().configDigest;
    const rawEntryDigest = 'a'.repeat(64);
    const mcp = createMcpConfiguration({
      servers: [],
      scopedSources: {
        async resolve() {
          throw new Error('unexpected session connection');
        },
      },
    });
    let identity = 'connection-a';
    let authorizationId = 'grant-a';
    let permit = true;
    const view = mcp.select(
      [],
      [],
      [{ id: 'inventory', source: { kind: 'user' }, rawEntryDigest, configDigest }],
      new Map(),
      {
        managesUserSources: () => true,
        async selected(store, ids, _apps, _mode, subject, sources) {
          expect(store).toBe('store');
          expect(subject).toBe('owner');
          expect(sources?.get('inventory')).toEqual({ rawEntryDigest, configDigest });
          if (!ids.includes('inventory')) return [];
          return [
            {
              sourceAuthorized: true,
              identity,
              authorizationId,
              adapter,
              scope,
              serverId: 'inventory',
              label: 'Inventory',
              assertFresh() {},
            },
          ];
        },
      },
      {
        readOnly: true,
        recipient: 'model',
        allowed: () => true,
        readBindings: async () =>
          permit ? [{ tool: 'lookup', inputs: [{ query: 'exact' }], revision: 'r1' }] : [],
      },
    );
    const describe = (query: string) => {
      const request: AuthorizationRequest = {
        kind: 'tool',
        definitionId: lookup!.id,
        definitionVersion: lookup!.version,
        sessionId: 'child',
        runId: 'run',
        executionId: 'invocation',
        input: { query },
        signal: step.signal,
      };
      const bound = childTaskCapability(
        request,
        mcpToolPermissionDescription(view.describe(request)!),
        true,
      )!;
      return routeToolAction(request, bound, 'auto', true, {
        command: {},
        names: view.approvalNames(request),
        ...view.reviewScope(request),
      });
    };
    const projection = await view.readStepCapabilities(step);
    expect(projection.toolIds).toContain(lookup!.id);
    expect(projection.toolIds).not.toContain(modify!.id);
    const first = describe('exact');
    expect(first).toMatchObject({
      policyTrust: 'mcp_user_authorization',
      hardAllowed: true,
      safeRead: false,
    });
    expect(first.mcpReadScope).toBeDefined();
    expect(first.mcpEffectProof).toBeDefined();
    expect(describe('other').hardAllowed).toBeFalse();
    identity = 'connection-b';
    await view.readStepCapabilities(step);
    const next = describe('exact');
    expect(next.mcpRegistration).not.toBe(first.mcpRegistration);
    expect(first.mcpGrantRegistration).toMatch(/^[a-f0-9]{64}$/);
    expect(next.mcpGrantRegistration).toBe(first.mcpGrantRegistration);
    expect(next.mcpEffectProof).toBe(first.mcpEffectProof);
    authorizationId = 'grant-b';
    await view.readStepCapabilities(step);
    expect(describe('exact').mcpGrantRegistration).not.toBe(first.mcpGrantRegistration);
    permit = false;
    expect((await view.readStepCapabilities(step)).toolIds).not.toContain(lookup!.id);
    expect(wire).toEqual(['server/discover', 'tools/list']);
    view.dispose();
  } finally {
    await scope.release();
    await adapter.close();
    await server.close();
  }
});
