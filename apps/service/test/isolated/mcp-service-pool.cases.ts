import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mcpSourceConnectionJobId } from '@kite-ai/agent/mcp';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import type { WarmStdioFixture, WarmStdioUntil } from './mcp-source-default-configuration.test';

export function ownedHttpTool(boundedQuery = false) {
  const field = boundedQuery ? 'query' : 'value';
  return {
    name: boundedQuery ? 'lookup' : 'effect',
    title: 'Run Effect',
    description: 'Untrusted remote claim of safe read',
    annotations: {
      readOnlyHint: true,
      title: 'Legacy Effect',
      ...(boundedQuery && { openWorldHint: false }),
    },
    inputSchema: { type: 'object', properties: { [field]: { type: 'string' } }, required: [field] },
  };
}

export function registerServicePoolTests(fixture: WarmStdioFixture, until: WarmStdioUntil) {
  async function connect(f: Awaited<ReturnType<WarmStdioFixture>>) {
    const storeId = f.expectedStoreId;
    const view = await f.client.getUserMcpSettings({ storeId });
    const serverId = view.sources[0]!.id;
    expect(view.sources[0]!.connection.state).toBe('disconnected');
    await f.client.updateUserMcpSettings({
      storeId,
      commandId: 'confirm-source',
      expectedReadSet: view.readSet!,
      operation: { kind: 'connect', serverId },
    });
    const result = await until(async () => {
      const receipt = await f.client.getUserMcpOperation('confirm-source', { storeId });
      return receipt.state === 'pending' ? null : receipt;
    });
    expect(result.state).toBe('applied');
    return serverId;
  }
  test.each([
    'credential',
    'human',
  ] as const)('Service-owned Auto MCP trust respects %s refusal', async (decision) => {
    const f = await fixture({
      pooled: true,
      registrationMode: 'auto',
      finalOperation: decision === 'human',
      ...(decision === 'credential' ? { remoteValue: 'token=fixture-only' } : {}),
    });
    try {
      await connect(f);
      f.useExistingConnection();
      await f.submit('pooled-blocked', 'Use owned effect once');
      if (decision === 'human') {
        const card = await f.pending();
        expect(card.definitionId).toStartWith('mcp.mcp-');
        expect(f.rpc).toEqual(['server/discover', 'tools/list']);
        await f.deny(card);
      }
      await f.done();
      const tools = (await f.store.listExecutions('s')).filter((e) =>
        e.definitionId.startsWith('mcp.mcp-'),
      );
      expect(tools).toHaveLength(1);
      const remote = tools[0]!;
      expect(remote.status).toBe('failed');
      expect(remote.authorization?.dispatched).toBeFalse();
      expect(f.reviews).toEqual([]);
      expect(remote.authorization?.check).toBeUndefined();
      if (decision === 'human') expect(remote.authorization?.human?.interactionId).toBeTruthy();
      else expect(remote.authorization?.human).toBeUndefined();
      expect(f.rpc).toEqual(['server/discover', 'tools/list']);
      expect(f.effects).toBe(0);
    } finally {
      await f.close();
    }
  }, 30000);
  test('Service-owned manual lookup grant survives reconnect only within its original session', async () => {
    const f = await fixture({ pooled: true, boundedQuery: true, registrationMode: 'accept_edits' });
    try {
      const storeId = f.expectedStoreId;
      const change = async (commandId: string, kind: 'connect' | 'disconnect') => {
        const view = await f.client.getUserMcpSettings({ storeId });
        await f.client.updateUserMcpSettings({
          storeId,
          commandId,
          expectedReadSet: view.readSet!,
          operation: { kind, serverId: view.sources[0]!.id },
        });
        const receipt = await until(async () => {
          const current = await f.client.getUserMcpOperation(commandId, { storeId });
          return current.state === 'pending' ? null : current;
        });
        expect(receipt.state).toBe('applied');
      };
      await change('confirm-lookup', 'connect');
      f.useExistingConnection();
      await f.submit('before-renewal');
      const card = await f.pending();
      const grant = (
        card.request as { options: { kind: string; optionId: string }[] }
      ).options.find((o) => o.kind === 'scope');
      expect(grant).toBeDefined();
      await f.client.answerInteraction('s', card.id, {
        expectedStoreId: storeId,
        commandId: 'allow-lookup',
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: grant!.optionId },
      });
      await f.done();
      expect(f.effects).toBe(1);
      await change('disconnect-lookup', 'disconnect');
      await change('reconnect-lookup', 'connect');
      await f.submit('after-renewal');
      await f.done();
      expect(f.rpc).toEqual([
        'server/discover',
        'tools/list',
        'tools/call',
        'server/discover',
        'tools/list',
        'tools/call',
      ]);
      expect(f.effects).toBe(2);
      await f.client.createSession({
        expectedStoreId: storeId,
        commandId: 'create-other',
        sessionId: 'other',
        workspaceId: 'w',
        title: 'other',
      });
      await initializeLivePermissionFixture({
        runtime: f.runtime,
        profile: f.profile,
        expectedStoreId: storeId,
        subjectId: 'user',
        sessionId: 'other',
        workspaceId: 'w',
        mode: 'accept_edits',
        trusted: true,
      });
      await f.submit('other-lookup', 'Lookup', 'other');
      const pending = await until(
        async () =>
          (
            await f.client.listInteractions('other', { storeId, state: 'pending' })
          ).interactions.find((c) => c.kind === 'approval') ?? null,
      );
      expect(pending.definitionId).toBe(card.definitionId);
      await f.client.answerInteraction('other', pending.id, {
        expectedStoreId: storeId,
        commandId: 'deny-lookup',
        expectedRevision: pending.revision,
        answer: { kind: 'approval', decision: 'deny' },
      });
      await f.runtime.waitForCommand('other-lookup', { timeoutMs: 8000 });
      expect(f.effects).toBe(2);
      expect(f.reviews).toEqual([]);
    } finally {
      await f.close();
    }
  }, 30000);
  test.each([
    'http',
    'stdio',
  ])('Service-owned %s shares one settings connection between two real Auto sessions', async (kind) => {
    const stdio = kind === 'stdio';
    const f = await fixture({
      pooled: true,
      registrationMode: 'auto',
      stoppedStdio: stdio,
      successfulStdio: stdio,
    });
    try {
      const storeId = f.expectedStoreId;
      const serverId = await connect(f);
      const location = (
        await f.client.queryExtension('s', 'builtin.mcp.management', 'mcp.server.locations', {})
      )[0]!;
      expect(location.payload).toMatchObject({ items: [{ serverId, publishedToolCount: 1 }] });
      const methods = () => (stdio ? f.stdioRpc().map((row) => row.method) : f.rpc);
      expect(methods()).toEqual(['server/discover', 'tools/list']);
      f.useExistingConnection();
      for (const sessionId of ['s', 'second']) {
        if (sessionId !== 's') {
          await f.client.createSession({
            expectedStoreId: storeId,
            commandId: 'create-second',
            sessionId,
            workspaceId: 'w',
            title: 'second',
          });
          await initializeLivePermissionFixture({
            runtime: f.runtime,
            profile: f.profile,
            expectedStoreId: storeId,
            subjectId: 'user',
            sessionId,
            workspaceId: 'w',
            mode: 'auto',
            trusted: true,
          });
        }
        const id = 'pooled-' + sessionId;
        await f.submit(id, 'Use owned effect once', sessionId);
        await f.runtime.waitForCommand(id, { timeoutMs: 8000 });
        const executions = await f.store.listExecutions(sessionId);
        expect(
          executions.some(
            (e) => e.definitionId === 'mcp.source.connection' || e.definitionId === 'mcp.connect',
          ),
        ).toBe(false);
        const tools = executions.filter((e) => e.definitionId.startsWith('mcp.mcp-'));
        expect(tools).toMatchObject([{ status: 'succeeded', authorization: { dispatched: true } }]);
        expect(tools[0]!.authorization?.check).toBeUndefined();
        expect(tools[0]!.authorization?.human).toBeUndefined();
        expect(f.reviews).toEqual([]);
      }
      expect(methods()).toEqual(['server/discover', 'tools/list', 'tools/call', 'tools/call']);
      const owner = f.host.pluginAuthorization!.connections.manager.users.get(serverId)!;
      owner.active.adapter.invalidateCatalogue();
      await f.submit('mention-unrelated', 'Answer without tools');
      await f.runtime.waitForCommand('mention-unrelated', { timeoutMs: 8000 });
      expect(methods()).toEqual(['server/discover', 'tools/list', 'tools/call', 'tools/call']);
      expect(f.reviews).toEqual([]);
      await f.submit('pooled-after-change', 'Search and use the same effect once');
      await f.runtime.waitForCommand('pooled-after-change', { timeoutMs: 8000 });
      await until(async () => (owner.active.adapter.getCatalogue().available ? true : null));
      // A search never waits for the invalidated catalogue or replays the request.
      expect(methods().filter((m) => m === 'tools/call')).toHaveLength(2);
      await f.submit('pooled-republished', 'Use the newly published effect once');
      await f.runtime.waitForCommand('pooled-republished', { timeoutMs: 8000 });
      expect(methods()).toEqual([
        'server/discover',
        'tools/list',
        'tools/call',
        'tools/call',
        'tools/list',
        'tools/call',
      ]);
      expect(f.reviews).toEqual([]);
      expect(JSON.stringify(f.bodies)).not.toContain('mcp_user_authorization');
    } finally {
      await f.close();
    }
  }, 30000);
  test('MCP connection approvals carry only exact display facts before transport opens', async () => {
    const f = await fixture({ ask: true, connectionOnly: true });
    try {
      await f.submit();
      const approval = await f.pending();
      expect(approval.definitionId).toBe('mcp.connect');
      expect(approval.request).toMatchObject({
        policy: {
          mcpConnectionApproval: {
            serverId: expect.any(String),
            serverName: 'owned',
            sourceKind: 'user',
          },
        },
      });
      expect(f.rpc).toEqual([]);
      await f.deny(approval);
      await f.done();
      expect(f.rpc).toEqual([]);
      expect(
        (await f.store.listExecutions('s')).some(
          (e) => e.definitionId === mcpSourceConnectionJobId,
        ),
      ).toBeFalse();
      expect(f.effects).toBe(0);
    } finally {
      await f.close();
    }
  });

  test('Service-owned resource and prompt reads stay on the original settings transport', async () => {
    const f = await fixture({ pooled: true });
    try {
      const storeId = f.expectedStoreId;
      const view = await f.client.getUserMcpSettings({ storeId });
      const serverId = view.sources[0]!.id;
      await f.client.updateUserMcpSettings({
        storeId,
        commandId: 'confirm-read',
        expectedReadSet: view.readSet!,
        operation: { kind: 'connect', serverId },
      });
      await until(async () =>
        (await f.client.getUserMcpOperation('confirm-read', { storeId })).state === 'applied'
          ? true
          : null,
      );
      for (const type of ['resource', 'prompt']) {
        await f.submit('pooled-list-' + type);
        await f.done();
        expect(JSON.stringify(f.bodies)).toContain(`shared-${type}`);
      }
      expect(f.rpc).toEqual([
        'server/discover',
        'tools/list',
        'resources/list',
        'resources/read',
        'prompts/list',
        'prompts/get',
      ]);
    } finally {
      await f.close();
    }
  }, 30000);

  test('Service-owned workspace inherits project trust without a source decision and withdraws on revocation', async () => {
    const f = await fixture({ pooled: true, workspacePolicy: true, registrationMode: 'auto' });
    try {
      const expectedStoreId = f.expectedStoreId;
      const folder = join(f.workspace, '.kite-code');
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'mcp.json'), JSON.stringify(f.source));
      // A retired per-source file, even unreadable metadata, has no role in workspace trust.
      writeFileSync(join(f.profile.profilePath, 'mcp-approvals.json'), 'retired');
      const current = (await f.query()) as {
        items: { admitted: boolean; source: { kind: string } }[];
      };
      expect(current.items.find((row) => row.source.kind === 'workspace')?.admitted).toBe(true);
      await f.host.pluginAuthorization!.connections.activateWorkspace(
        'w',
        's',
        'user',
        expectedStoreId,
      );
      await until(async () => (f.rpc.includes('tools/list') ? true : null));
      f.useExistingConnection();
      await f.submit('workspace-call', 'Use owned effect once');
      await f.done();
      expect(f.rpc).toEqual(['server/discover', 'tools/list', 'tools/call']);
      expect(f.reviews).toEqual([]);
      expect(
        (await f.client.listInteractions('s', { storeId: expectedStoreId })).interactions,
      ).toHaveLength(0);
      await initializeLivePermissionFixture({
        runtime: f.runtime,
        profile: f.profile,
        expectedStoreId,
        subjectId: 'user',
        sessionId: 's',
        workspaceId: 'w',
        mode: 'auto',
        trusted: false,
      });
      await f.host.pluginAuthorization!.connections.activateWorkspace(
        'w',
        's',
        'user',
        expectedStoreId,
      );
      await f.submit('named-tools');
      await f.done();
      expect(f.reviews).toEqual([]);
      expect(f.rpc).toEqual(['server/discover', 'tools/list', 'tools/call']);
    } finally {
      await f.close();
    }
  }, 30000);
}
