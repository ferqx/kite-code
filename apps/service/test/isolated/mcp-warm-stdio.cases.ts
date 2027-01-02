import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { mcpSourceConnectionJobId } from '@kite-ai/agent/mcp';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import type {
  WarmStdioApproveOpening,
  WarmStdioFixture,
  WarmStdioUntil,
} from './mcp-source-default-configuration.test';

export function registerWarmStdioTests(
  fixture: WarmStdioFixture,
  approveOpening: WarmStdioApproveOpening,
  until: WarmStdioUntil,
) {
  test('Auto exact warm STDIO connection does not ask again or start another Job', async () => {
    const f = await fixture({
      registrationMode: 'auto',
      connectionOnly: true,
      stoppedStdio: true,
      successfulStdio: true,
    });
    try {
      await f.submit();
      await approveOpening(f);
      expect((await f.done()).status).toBe('completed');
      await f.submit('warm-connect');
      expect((await f.done()).status).toBe('completed');
      const executions = await f.store.listExecutions('s');
      const connections = executions.filter((e) => e.definitionId === 'mcp.connect');
      expect(connections).toHaveLength(2);
      expect(
        connections.every((e) => e.status === 'succeeded' && e.authorization?.dispatched),
      ).toBe(true);
      expect(connections[1]?.authorization?.human).toBeUndefined();
      expect(executions.filter((e) => e.definitionId === mcpSourceConnectionJobId)).toHaveLength(1);
      expect(f.stdioRpc().filter((r) => r.method === 'server/discover')).toHaveLength(1);
      expect(f.stdioRpc().filter((r) => r.method === 'tools/list')).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 25000);

  test('Auto authorized warm STDIO loses live owner before dispatch and cannot reopen transport', async () => {
    const f = await fixture({
      registrationMode: 'auto',
      connectionOnly: true,
      stoppedStdio: true,
      successfulStdio: true,
    });
    try {
      await f.submit();
      await approveOpening(f);
      expect((await f.done()).status).toBe('completed');
      const job = (await f.store.listExecutions('s')).find(
        (e) => e.definitionId === mcpSourceConnectionJobId,
      )!;
      const originalMark = f.store.markDispatching.bind(f.store);
      let injected = false;
      f.store.markDispatching = async (input) => {
        const snapshot = JSON.stringify(input.authorization.snapshot);
        if (!injected && snapshot?.includes('"mcpLiveConnectionId"')) {
          expect(snapshot).toContain(job.id);
          injected = true;
          await f.client.cancelExecution('s', {
            expectedStoreId: f.expectedStoreId,
            commandId: 'stop-between-preflight-and-dispatch',
            kind: 'execution.cancel',
            executionId: job.id,
          });
          await until(async () => {
            const current = (await f.store.listExecutions('s')).find((e) => e.id === job.id);
            return current && !['running', 'dispatching', 'planned'].includes(current.status)
              ? current
              : null;
          });
        }
        return originalMark(input);
      };
      await f.submit('warm-connect');
      expect((await f.done()).status).toBe('completed');
      expect(injected).toBe(true);
      const executions = await f.store.listExecutions('s');
      const second = executions.find(
        (e) => e.definitionId === 'mcp.connect' && e.rootWorkCommandId === 'warm-connect',
      );
      expect(second?.status).toBe('failed');
      expect(second?.authorization?.dispatched).toBe(true);
      expect(second?.authorization?.human).toBeUndefined();
      expect(JSON.stringify(second?.result)).toContain('mcp_connection_unavailable');
      expect(executions.filter((e) => e.definitionId === mcpSourceConnectionJobId)).toHaveLength(1);
      expect(f.stdioRpc().filter((r) => r.method === 'server/discover')).toHaveLength(1);
      expect(f.stdioRpc().filter((r) => r.method === 'tools/list')).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 25000);

  test('Auto warm STDIO never crosses session owner', async () => {
    const f = await fixture({
      registrationMode: 'auto',
      connectionOnly: true,
      stoppedStdio: true,
      successfulStdio: true,
    });
    try {
      await f.submit();
      await approveOpening(f);
      expect((await f.done()).status).toBe('completed');
      const id = ((await f.query()) as { items: { id: string }[] }).items[0]!.id;
      await f.client.createSession({
        expectedStoreId: f.expectedStoreId,
        commandId: 'create-other',
        sessionId: 'other',
        workspaceId: 'w',
        title: 'other',
      });
      await initializeLivePermissionFixture({
        runtime: f.runtime,
        profile: f.profile,
        expectedStoreId: f.expectedStoreId,
        subjectId: 'user',
        sessionId: 'other',
        workspaceId: 'w',
        mode: 'auto',
        trusted: true,
      });
      // Use the real named-search path. The other session receives its own connection approval.
      await f.submit('other-connect', 'Use source ' + id, 'other');
      const card = await until(
        async () =>
          (
            await f.client.listInteractions('other', {
              storeId: f.expectedStoreId,
              state: 'pending',
            })
          ).interactions.find((row) => row.kind === 'approval') ?? null,
      );
      expect(card.definitionId).toBe('mcp.connect');
      await f.client.answerInteraction('other', card.id, {
        expectedStoreId: f.expectedStoreId,
        commandId: 'deny-other',
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'deny' },
      });
      await f.runtime.waitForCommand('other-connect', { timeoutMs: 8000 });
      const executions = await f.store.listExecutions('other');
      expect(
        executions.find((e) => e.definitionId === 'mcp.connect')?.authorization?.dispatched,
      ).toBe(false);
      expect(executions.filter((e) => e.definitionId === mcpSourceConnectionJobId)).toHaveLength(0);
      expect(f.stdioRpc().filter((r) => r.method === 'server/discover')).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 25000);

  for (const change of ['changed', 'stopped', 'removed'] as const) {
    test('Auto STDIO reopens only an unchanged target after source ' + change, async () => {
      const f = await fixture({
        registrationMode: 'auto',
        connectionOnly: true,
        stoppedStdio: true,
        successfulStdio: true,
      });
      try {
        await f.submit();
        await approveOpening(f);
        expect((await f.done()).status).toBe('completed');
        const job = (await f.store.listExecutions('s')).find(
          (e) => e.definitionId === mcpSourceConnectionJobId,
        )!;
        if (change === 'changed') {
          const next = structuredClone(f.source);
          const entry = next.mcpServers.owned;
          if (!('args' in entry) || !entry.args) throw Error('STDIO required');
          entry.args.push('--new-config');
          writeFileSync(f.sourcePath, JSON.stringify(next));
        } else if (change === 'removed') {
          writeFileSync(f.sourcePath, JSON.stringify({ mcpServers: {} }));
        } else {
          await f.client.cancelExecution('s', {
            expectedStoreId: f.expectedStoreId,
            commandId: 'stop-original',
            kind: 'execution.cancel',
            executionId: job.id,
          });
          await until(async () => {
            const current = (await f.store.listExecutions('s')).find((e) => e.id === job.id);
            return current && !['running', 'dispatching', 'planned'].includes(current.status)
              ? current
              : null;
          });
        }
        await f.submit('warm-connect');
        if (change === 'changed') {
          const next = await f.pending();
          expect(next.definitionId).toBe('mcp.connect');
          await f.deny(next);
        }
        expect((await f.done()).status).toBe(change === 'changed' ? 'cancelled' : 'completed');
        const executions = await f.store.listExecutions('s');
        const second = executions.find(
          (e) => e.definitionId === 'mcp.connect' && e.rootWorkCommandId === 'warm-connect',
        );
        const count = change === 'stopped' ? 2 : 1;
        expect(second?.authorization?.dispatched ?? false).toBe(change === 'stopped');
        expect(executions.filter((e) => e.definitionId === mcpSourceConnectionJobId)).toHaveLength(
          count,
        );
        expect(f.stdioRpc().filter((r) => r.method === 'server/discover')).toHaveLength(count);
        expect(f.stdioRpc().filter((r) => r.method === 'tools/list')).toHaveLength(count);
      } finally {
        await f.close();
      }
    }, 25000);
  }
}
