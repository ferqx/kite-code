import { expect, test } from 'bun:test';
import type { AgentClient } from '@kite-ai/client';
import { SidebarPages } from '../../electron/caller/sidebar-pages';

const workspaces = Array.from({ length: 21 }, (_, i) => ({
  id: `w-${i + 1}`,
  rootUri: `file:///w-${i + 1}`,
  name: `Workspace ${i + 1}`,
}));
const fixture = () => {
  const requests: {
    workspaceId?: string;
    sessionIds?: string;
    limit?: number;
    order?: 'recent';
  }[] = [];
  const workspaceLimits: number[] = [];
  const client: Pick<
    AgentClient,
    'listWorkspaceDirectory' | 'getWorkspace' | 'listSessionDirectory'
  > = {
    async getWorkspace(id) {
      return workspaces.find((row) => row.id === id)!;
    },
    async listWorkspaceDirectory({ storeId, afterSeq, limit = 200 }) {
      workspaceLimits.push(limit);
      const start = Number(afterSeq ?? '0');
      const items = workspaces.slice(start, start + limit).map((workspace, index) => ({
        workspace,
        seq: String(start + index + 1),
      }));
      return {
        storeId,
        snapshotCursor: '30',
        upperSeq: '21',
        highWaterSeq: '21',
        nextAfterSeq: start + items.length < 21 ? items.at(-1)!.seq : null,
        items,
      };
    },
    async listSessionDirectory({ storeId, workspaceId, sessionIds, order, afterSeq, limit = 200 }) {
      requests.push({ workspaceId, sessionIds, order, limit });
      const start = Number(afterSeq ?? '0');

      const row = (id: string, workspaceId: string) => ({
        id,
        workspaceId,
        title: id,
        deletedAt: null,
        parentSessionId: null,
        controlRevision: '0',
        nextSeq: '0',
        contextSelectionId: 'selection',
      });
      const items = (
        sessionIds
          ? sessionIds
              .split(',')
              .map((id) => row(id, id.split('-s-')[0] === id ? 'w-3' : id.split('-s-')[0]!))
          : Array.from({ length: Math.min(limit, 21 - start) }, (_, i) =>
              row(`${workspaceId}-s-${start + i + 1}`, workspaceId!),
            )
      ).map((session, index) => ({ session, seq: String(start + index + 1) }));
      return {
        storeId,
        snapshotCursor: '30',
        upperSeq: '50',
        highWaterSeq: '50',
        nextAfterSeq: !sessionIds && start + items.length < 21 ? items.at(-1)!.seq : null,
        items,
      };
    },
  };
  return { client, requests, workspaceLimits };
};

test('opening a project starts visible badge reads without waiting for the workspace list', async () => {
  const { client, requests } = fixture();
  const pages = new SidebarPages();
  const read = () => pages.read(client, 'store', undefined, new AbortController().signal);
  await read();
  requests.length = 0;
  const list = client.listWorkspaceDirectory;
  const gate = Promise.withResolvers<void>();
  client.listWorkspaceDirectory = async (...args) => {
    await gate.promise;
    return list(...args);
  };
  pages.action({ kind: 'workspace.open', workspaceId: 'w-2' });
  const opening = read();
  try {
    expect(requests[0]?.sessionIds).toContain('w-1-s-1');
  } finally {
    gate.resolve();
  }
  expect((await opening).paging.workspaces.map((row) => row.workspaceId)).toEqual(['w-1', 'w-2']);
});

test('cold sidebar reads one project page and only the remembered project session page, with precise pinned rows', async () => {
  const { client, requests, workspaceLimits } = fixture();
  const pages = new SidebarPages();
  const read = () =>
    pages.read(
      client,
      'store',
      { workspaceId: 'w-21', id: 'previous' },
      new AbortController().signal,
      ['pinned'],
    );
  const initial = await read();
  expect(workspaceLimits).toEqual([16]);
  expect(initial.workspaces.map((row) => row.id)).toEqual([
    ...workspaces.slice(0, 16).map((row) => row.id),
    'w-21',
  ]);
  expect(requests).toEqual([
    { workspaceId: undefined, sessionIds: 'pinned', limit: 1, order: undefined },
    { workspaceId: 'w-21', sessionIds: undefined, limit: 5, order: 'recent' },
  ]);
  expect(initial.sessions).toHaveLength(6);
  expect(initial.paging).toEqual({
    workspacesMore: true,
    workspaces: [{ workspaceId: 'w-21', more: true }],
  });

  requests.length = 0;
  pages.observeSession('w-21-s-2');
  await read();
  await read();
  expect(requests.filter((q) => q.order === 'recent')).toHaveLength(0);
  pages.observeSession('w-21-s-19');
  await read();
  await read();
  expect(requests.filter((q) => q.order === 'recent')).toHaveLength(1);
  requests.length = 0;
  pages.action({ kind: 'workspace.close', workspaceId: 'w-21' });
  pages.action({ kind: 'workspace.open', workspaceId: 'w-2' });
  await read();
  expect(requests.map((q) => q.workspaceId)).toEqual([undefined, 'w-2']);

  requests.length = 0;
  pages.action({ kind: 'sessions.more', workspaceId: 'w-2' });
  expect((await read()).sessions).toHaveLength(16);
  expect(requests.at(-1)).toMatchObject({ workspaceId: 'w-2', limit: 10 });
  pages.action({ kind: 'workspaces.more' });
  expect((await read()).paging.workspacesMore).toBe(false);
});
