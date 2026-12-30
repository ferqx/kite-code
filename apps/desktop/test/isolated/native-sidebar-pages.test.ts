import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import type { AgentClient } from '@kite-ai/client';
import { temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { deleteArchivedChat } from '../../electron/caller/archive';
import { SidebarPages, sidebarPages } from '../../electron/caller/sidebar-pages';
import { manageStorage } from '../../electron/caller/storage';
import { NativeCaller } from '../../electron/native-caller';
import { createNativeSessionSidebar } from '../../electron/session-sidebar';

const workspaces = Array.from({ length: 21 }, (_, i) => ({
  id: `w-${i + 1}`,
  rootUri: `file:///w-${i + 1}`,
  name: `Workspace ${i + 1}`,
}));
const fixture = (size = 2) => {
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
      const items = workspaces
        .slice(start, Math.min(size, start + limit, start + 16))
        .map((workspace, index) => ({
          workspace,
          seq: String(start + index + 1),
        }));
      return {
        storeId,
        snapshotCursor: '30',
        upperSeq: '21',
        highWaterSeq: '21',
        nextAfterSeq: start + items.length < size ? items.at(-1)!.seq : null,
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

test('a full refresh can finish before an in-flight continuation without losing the new rows', async () => {
  const { client, workspaceLimits } = fixture(1);
  const port = Object.assign(client, {
    serverInfo: { storeId: 'store', capabilities: [] },
    disposeNetwork() {},
  });
  const caller = new NativeCaller(port as unknown as AgentClient, () => {});
  caller.generation = 1;
  const pages = sidebarPages(caller, true)!;
  const gate = Promise.withResolvers<void>();
  try {
    const initial = await caller.readDirectory();
    const list = client.listSessionDirectory;
    let continuations = 0;
    client.listSessionDirectory = async (input, options) => {
      if (input.afterSeq) {
        continuations++;
        await gate.promise;
      }
      const page = await list(input, options);
      if (!input.sessionIds) return page;
      return {
        ...page,
        items: page.items.map((item) => ({
          ...item,
          session: { ...item.session, title: 'Updated during pagination' },
        })),
      };
    };
    expect(continuations).toBe(0);
    pages.action({ kind: 'sessions.more', workspaceId: 'w-1' });
    const more = caller.readDirectory(true);
    const refresh = caller.readDirectory();
    expect(caller.directory === initial).toBe(true);
    const refreshed = await refresh;
    gate.resolve();
    const continued = await more;
    expect(continuations).toBe(1);
    expect(continued.sessions).toHaveLength(15);
    expect(continued.sessions[0]?.title).toBe('Updated during pagination');
    expect(refreshed.sessions).toHaveLength(5);
    expect(workspaceLimits).toEqual([200, 200]);
    expect([initial, refreshed, continued].map((row) => row.paging?.revision)).toEqual([1, 2, 3]);
  } finally {
    gate.resolve();
    await caller.close();
  }
});

test('show more reads only the requested project and preserves published rows and badge updates', async () => {
  const { client, requests, workspaceLimits } = fixture();
  const pages = new SidebarPages();
  const signal = new AbortController().signal;
  pages.include('w-2');
  const current = { storeId: 'store', ...(await pages.read(client, 'store', undefined, signal)) };
  const other = current.sessions.find((row) => row.workspaceId === 'w-1')!;
  const updated = current.sessions.find((row) => row.workspaceId === 'w-2')!;
  current.sessions = current.sessions.map((row) =>
    row === updated ? { ...row, title: 'Updated' } : row,
  );
  requests.length = 0;
  pages.action({ kind: 'sessions.more', workspaceId: 'w-2' });
  const next = (await pages.readProjectPage(client, current, signal))?.apply(current);
  expect(workspaceLimits).toEqual([200]);
  expect(requests).toEqual([
    { workspaceId: 'w-2', order: 'recent', limit: 10, sessionIds: undefined },
  ]);
  expect(next?.workspaces === current.workspaces).toBe(true);
  expect(next?.sessions.find((row) => row.id === other.id) === other).toBe(true);
  expect(next?.sessions.find((row) => row.id === updated.id)?.title).toBe('Updated');
  expect(next?.sessions.filter((row) => row.workspaceId === 'w-2')).toHaveLength(15);
  if (!next) throw Error('missing continued page');
  requests.length = 0;
  const list = client.listSessionDirectory;
  client.listSessionDirectory = async (input, options) => {
    expect(input.afterSeq).toBeUndefined();
    const page = await list(input, options);
    return {
      ...page,
      items: page.items.map((item, index) =>
        index === 0 ? { ...item, session: { ...item.session, id: 'newest' } } : item,
      ),
    };
  };
  pages.action({ kind: 'workspace.open', workspaceId: 'w-2' });
  const reopened = (await pages.readProjectPage(client, next, signal))?.apply(next);
  expect(requests).toEqual([
    { workspaceId: 'w-2', order: 'recent', limit: 15, sessionIds: undefined },
  ]);
  expect(reopened?.sessions.filter((row) => row.workspaceId === 'w-2')).toHaveLength(15);
  expect(reopened?.sessions.find((row) => row.workspaceId === 'w-2')?.id).toBe('newest');
  expect(reopened?.sessions.some((row) => row.id === updated.id)).toBe(false);
  expect(reopened?.sessions.find((row) => row.id === other.id) === other).toBe(true);
  expect(workspaceLimits).toEqual([200]);
});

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

test('cold sidebar reads five recent sessions for every project across directory pages', async () => {
  const { client, requests, workspaceLimits } = fixture(21);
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
  expect(workspaceLimits).toEqual([200, 200]);
  expect(initial.workspaces.map((row) => row.id)).toEqual(workspaces.map((row) => row.id));
  expect(requests).toEqual([
    { workspaceId: undefined, sessionIds: 'pinned', limit: 1, order: undefined },
    ...workspaces.map(({ id }) => ({
      workspaceId: id,
      sessionIds: undefined,
      limit: 5,
      order: 'recent' as const,
    })),
  ]);
  expect(initial.sessions).toHaveLength(106);
  expect(initial.paging).toEqual({
    workspacesMore: false,
    workspaces: workspaces.map(({ id }) => ({ workspaceId: id, more: true })),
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
  pages.action({ kind: 'workspace.open', workspaceId: 'w-2' });
  await read();
  expect(requests.map((q) => q.workspaceId)).toEqual([undefined, undefined, undefined, 'w-2']);

  requests.length = 0;
  pages.action({ kind: 'sessions.more', workspaceId: 'w-2' });
  expect((await read()).sessions).toHaveLength(116);
  expect(requests.at(-1)).toMatchObject({ workspaceId: 'w-2', limit: 10 });
  pages.action({ kind: 'workspaces.more' });
  expect((await read()).paging.workspacesMore).toBe(false);
});

test('a click without any prefetch publishes while another project refresh is blocked and survives the late result', async () => {
  const { client, requests } = fixture();
  const caller = new NativeCaller(
    Object.assign(client, {
      serverInfo: { storeId: 'store', capabilities: [] },
      disposeNetwork() {},
    }) as unknown as AgentClient,
    () => {},
  );
  caller.generation = 1;
  const pages = sidebarPages(caller, true)!;
  const gate = Promise.withResolvers<void>();
  try {
    await caller.readDirectory();
    pages.observeSession('w-2-s-2');
    const list = client.listWorkspaceDirectory;
    client.listWorkspaceDirectory = async (...args) => {
      await gate.promise;
      return list(...args);
    };
    requests.length = 0;
    const refresh = caller.readDirectory();
    const click = caller.invoke({
      method: 'directory.page',
      generation: 1,
      action: { kind: 'sessions.more', workspaceId: 'w-1' },
    });
    const value = await Promise.race([click, Bun.sleep(500).then(() => undefined)]);
    expect(value && 'sessions' in value && value.sessions.length).toBe(20);
    expect(requests.filter((row) => row.order === 'recent')).toEqual([
      { workspaceId: 'w-1', limit: 10, order: 'recent', sessionIds: undefined },
    ]);
    gate.resolve();
    expect((await refresh).sessions).toHaveLength(20);
    expect(caller.directory?.sessions).toHaveLength(20);
  } finally {
    gate.resolve();
    await caller.close();
  }
});

test('a reconnect without a retained cursor reads only the clicked project from its first row', async () => {
  const { client, requests, workspaceLimits } = fixture();
  const pages = new SidebarPages();
  const signal = new AbortController().signal;
  const current = { storeId: 'store', ...(await pages.read(client, 'store', undefined, signal)) };
  pages.resetMembership();
  requests.length = 0;
  pages.action({ kind: 'sessions.more', workspaceId: 'w-1' });
  const next = (await pages.readProjectPage(client, current, signal))?.apply(current);
  expect(next?.sessions.filter((row) => row.workspaceId === 'w-1')).toHaveLength(15);
  expect(next?.sessions.filter((row) => row.workspaceId === 'w-2')).toHaveLength(5);
  expect(requests).toEqual([
    { workspaceId: 'w-1', limit: 15, order: 'recent', sessionIds: undefined },
  ]);
  expect(workspaceLimits).toEqual([200]);
});

test('a known newer directory cursor skips the doomed continuation and loads the target range once', async () => {
  const { client, requests } = fixture();
  const pages = new SidebarPages();
  const signal = new AbortController().signal;
  await pages.read(client, 'store', undefined, signal);
  const list = client.listWorkspaceDirectory;
  client.listWorkspaceDirectory = async (...args) => ({
    ...(await list(...args)),
    snapshotCursor: '31',
  });
  const current = { storeId: 'store', ...(await pages.read(client, 'store', undefined, signal)) };
  requests.length = 0;
  pages.action({ kind: 'sessions.more', workspaceId: 'w-1' });
  const next = await pages.readProjectPage(client, current, signal);
  expect(next?.apply(current).sessions).toHaveLength(20);
  expect(requests).toEqual([
    { workspaceId: 'w-1', limit: 15, order: 'recent', sessionIds: undefined },
  ]);
});

test('sidebar batches validate targets outside the visible pages before one layout write', async () => {
  const root = temporaryDirectory('kite-sidebar-batch-');
  const { client, requests } = fixture(2);
  const port = Object.assign(client, {
    serverInfo: { storeId: 'store', capabilities: ['sessions'] },
    disposeNetwork() {},
  });
  const caller = new NativeCaller(port as unknown as AgentClient, () => {});
  const sidebar = createNativeSessionSidebar(root, (storeId) => caller.sidebarChanged(storeId));
  Object.assign(caller, { sessionSidebar: sidebar });
  caller.generation = 1;
  caller.directoryEnabled = true;
  sidebarPages(caller, true);
  const request = {
    method: 'session.sidebar.change',
    generation: 1,
    expectedStoreId: 'store',
    sessionId: 'w-1-s-20',
    change: {
      kind: 'batch',
      revision: 0,
      additionalIds: ['w-2-s-21'],
      operation: { kind: 'pin', pinned: true },
    },
  } as const;
  try {
    const initial = await caller.readDirectory();
    expect(initial.sessions.some(({ id }) => id === request.sessionId)).toBe(false);
    await caller.invoke(request);
    expect(requests.some(({ sessionIds }) => sessionIds === 'w-1-s-20,w-2-s-21')).toBe(true);
    expect(sidebar.read('store').revision).toBe(1);
    await caller.directoryRefreshing;
    const updated = caller.directoryState()!;
    expect(updated.sessions.map(({ id }) => id)).toContain('w-1-s-20');
    expect(updated.sessions.map(({ id }) => id)).toContain('w-2-s-21');
    expect(updated.paging?.workspaces.every((row) => row.more)).toBe(true);
    const before = sidebar.read('store');
    await expect(caller.invoke(request)).rejects.toThrow('session_sidebar_changed');
    await expect(caller.invoke({ ...request, expectedStoreId: 'foreign' })).rejects.toThrow();
    await expect(
      caller.invoke({
        ...request,
        change: { ...request.change, revision: 1, additionalIds: ['w-3-s-14'] },
      }),
    ).rejects.toThrow('session_scope_unavailable');
    expect(sidebar.read('store')).toBe(before);
  } finally {
    await caller.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('archive reads only archived roots beyond visible pages and restores exactly one current row', async () => {
  const root = temporaryDirectory('kite-archive-');
  const { client, requests } = fixture(2);
  const port = Object.assign(client, {
    serverInfo: { storeId: 'store', capabilities: ['sessions', 'session_directory_activity'] },
    disposeNetwork() {},
  });
  const caller = new NativeCaller(port as unknown as AgentClient, () => {});
  const sidebar = createNativeSessionSidebar(root, (storeId) => caller.sidebarChanged(storeId));
  const sessionId = 'w-1-s-20';
  for (let n = 1; n <= 50; n++) {
    sidebar.change('store', `w-2-s-${n}`, { kind: 'archive', archived: true });
  }
  sidebar.change('store', sessionId, { kind: 'archive', archived: true });
  sidebar.change('store', 'w-3-s-1', { kind: 'archive', archived: true });
  Object.assign(caller, { sessionSidebar: sidebar });
  caller.generation = 1;
  caller.directoryEnabled = true;
  sidebarPages(caller, true);
  const read = {
    method: 'settings.archive.read',
    generation: 1,
    expectedStoreId: 'store',
    offset: 0,
  } as const;
  const restore = {
    method: 'settings.archive.restore',
    generation: 1,
    expectedStoreId: 'store',
    sessionId,
    revision: 52,
  } as const;
  try {
    const initial = await caller.readDirectory();
    expect(initial.sessions.some(({ id }) => id === sessionId)).toBe(false);
    requests.length = 0;
    const first = await caller.invoke(read);
    expect(first).toMatchObject({
      kind: 'settings.archive',
      storeId: 'store',
      canDelete: true,
      revision: 52,
      nextOffset: 50,
    });
    if (!first || !('rows' in first) || !('kind' in first) || first.kind !== 'settings.archive')
      throw Error('missing_archive_rows');
    expect(first.rows).toHaveLength(49);
    expect(first.rows.find((row) => row.id === sessionId)).toEqual({
      id: sessionId,
      workspaceId: 'w-1',
      project: 'Workspace 1',
      title: sessionId,
    });
    expect(requests.map(({ limit }) => limit)).toEqual([50]);
    expect(await caller.invoke({ ...read, offset: 50, revision: 52 })).toEqual({
      kind: 'settings.archive',
      storeId: 'store',
      canDelete: true,
      revision: 52,
      rows: [2, 1].map((n) => ({
        id: `w-2-s-${n}`,
        workspaceId: 'w-2',
        project: 'Workspace 2',
        title: `w-2-s-${n}`,
      })),
    });
    await expect(caller.invoke({ ...read, expectedStoreId: 'foreign' })).rejects.toThrow();
    await expect(caller.invoke({ ...restore, revision: 51 })).rejects.toThrow(
      'session_sidebar_changed',
    );
    await expect(caller.invoke({ ...restore, sessionId: 'w-1-s-2' })).rejects.toThrow(
      'session_sidebar_changed',
    );
    await expect(caller.invoke({ ...restore, sessionId: 'w-3-s-1' })).rejects.toThrow(
      'session_scope_unavailable',
    );
    expect(sidebar.read('store').revision).toBe(52);
    expect(await caller.invoke(restore)).toEqual({
      kind: 'settings.archive.restored',
      storeId: 'store',
      revision: 53,
      sessionId,
    });
    expect(sidebar.read('store').entries.some((entry) => entry.sessionId === sessionId)).toBe(
      false,
    );
    await expect(caller.invoke({ ...read, revision: 52, offset: 50 })).rejects.toThrow(
      'session_sidebar_changed',
    );
    await caller.directoryRefreshing;
  } finally {
    await caller.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('archive deletion rechecks a paged target after confirmation and cannot act on a restored chat', async () => {
  const root = temporaryDirectory('kite-archive-delete-');
  const { client } = fixture(2);
  const sessionId = 'w-1-s-20';
  const port = Object.assign(client, {
    serverInfo: {
      storeId: 'store',
      capabilities: ['sessions', 'session_state', 'session_directory_activity'],
    },
    async getSessionState(id: string) {
      const result = await client.listSessionDirectory({ storeId: 'store', sessionIds: id });
      return {
        storeId: 'store',
        session: { ...result.items[0]!.session, title: 'Verified title' },
      };
    },
    disposeNetwork() {},
  });
  const caller = new NativeCaller(port as unknown as AgentClient, () => {});
  const sidebar = createNativeSessionSidebar(root, (storeId) => caller.sidebarChanged(storeId));
  sidebar.change('store', sessionId, { kind: 'archive', archived: true });
  Object.assign(caller, { sessionSidebar: sidebar });
  caller.generation = 1;
  caller.directoryEnabled = true;
  sidebarPages(caller, true);
  const request = {
    method: 'settings.archive.delete',
    generation: 1,
    expectedStoreId: 'store',
    sessionId,
    revision: 1,
  } as const;
  try {
    const initial = await caller.readDirectory();
    expect(initial.sessions.some((row) => row.id === sessionId)).toBe(false);
    const batch = {
      method: 'settings.storage.deleteChats' as const,
      generation: 1,
      expectedStoreId: 'store',
      revision: 1,
      targets: [{ id: sessionId }],
    };
    expect(
      await manageStorage(
        caller,
        batch,
        () => {},
        async (kind, labels) => {
          expect(kind).toBe('storage-chats');
          expect(labels).toEqual([sessionId]);
          return false;
        },
      ),
    ).toMatchObject({ phase: 'cancelled', applied: [] });
    // The session's freshly observed title differs from the directory label.
    expect(
      await manageStorage(
        caller,
        batch,
        () => {},
        async () => true,
      ),
    ).toMatchObject({ phase: 'failed', applied: [] });
    expect(
      await manageStorage(
        caller,
        { ...batch, targets: [{ id: 'w-1-s-1' }] },
        () => {},
        async () => true,
      ),
    ).toMatchObject({ phase: 'failed', applied: [] });
    expect(caller.sessions.submissions).toEqual([]);
    const cancelled = await deleteArchivedChat(caller, request, async (label) => {
      expect(label).toBe('Verified title');
      return false;
    });
    expect(cancelled.phase).toBe('cancelled');
    expect(caller.sessions.submissions).toEqual([]);
    await expect(
      deleteArchivedChat(caller, request, async () => {
        sidebar.change('store', sessionId, { kind: 'archive', archived: false });
        return true;
      }),
    ).rejects.toThrow('session_sidebar_changed');
    expect(caller.sessions.submissions).toEqual([]);
    expect(caller.archiveDeletion).toBeUndefined();
  } finally {
    await caller.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('storage deletes only confirmed archived chats through normal directory receipts', async () => {
  const root = temporaryDirectory('kite-archive-batch-');
  const { client } = fixture(2);
  const ids = ['w-1-s-2', 'w-1-s-20'];
  const sent: string[] = [];
  const port = Object.assign(client, {
    serverInfo: {
      storeId: 'store',
      capabilities: ['sessions', 'session_state', 'session_directory_activity'],
    },
    async getSessionState(id: string) {
      const page = await client.listSessionDirectory({ storeId: 'store', sessionIds: id });
      return { storeId: 'store', session: page.items[0]!.session };
    },
    async deleteSession(
      id: string,
      input: { commandId: string; expectedStoreId: string; ifRevision: string },
    ) {
      sent.push(id);
      const page = await client.listSessionDirectory({ storeId: 'store', sessionIds: id });
      return {
        command: {
          id: input.commandId,
          originStoreId: input.expectedStoreId,
          kind: 'session.delete',
          sessionId: id,
          status: 'applied',
          receipt: {
            outcome: 'delete_requested',
            stopConfirmed: false,
            session: {
              ...page.items[0]!.session,
              controlRevision: String(BigInt(input.ifRevision) + 1n),
              deletedAt: Date.now(),
            },
          },
        },
      };
    },
    disposeNetwork() {},
  });
  const caller = new NativeCaller(port as unknown as AgentClient, () => {});
  const sidebar = createNativeSessionSidebar(root, (storeId) => caller.sidebarChanged(storeId));
  for (const id of ids) sidebar.change('store', id, { kind: 'archive', archived: true });
  Object.assign(caller, { sessionSidebar: sidebar, generation: 1, directoryEnabled: true });
  sidebarPages(caller, true);
  try {
    await caller.readDirectory();
    let confirmations = 0;
    const receipt = await manageStorage(
      caller,
      {
        method: 'settings.storage.deleteChats',
        generation: 1,
        expectedStoreId: 'store',
        revision: 2,
        targets: ids.map((id) => ({ id })),
      },
      () => {},
      async (kind, labels) => {
        confirmations++;
        expect(kind).toBe('storage-chats');
        expect(labels).toEqual(ids);
        expect(sent).toEqual([]);
        return true;
      },
    );
    expect(receipt).toMatchObject({ phase: 'applied', applied: ids });
    expect(confirmations).toBe(1);
    expect(sent).toEqual(ids);
    await caller.directoryRefreshing;
  } finally {
    await caller.close();
    rmSync(root, { recursive: true, force: true });
  }
});
