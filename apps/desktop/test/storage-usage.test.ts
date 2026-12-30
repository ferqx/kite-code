import { expect, test } from 'bun:test';
import { decodeNativeRequest } from '../electron/decode-native-request';
import { isNativeSettingsReply, isNativeSettingsRequest } from '../src/native-settings-bridge';

test('only usage totals reach the display', () => {
  const stats = {
    sizes: { sessions: 11, library: 6, worktrees: 4, other: 2 },
  };
  const root = '/private/profile';
  const value = { kind: 'settings.storage', storeId: 'store', ...stats };
  expect(isNativeSettingsReply({ ok: true, value })).toBe(true);
  for (const invalid of [
    { path: root },
    { capacity: 100 },
    { sizes: { ...stats.sizes, other: -1 } },
    { sizes: { ...stats.sizes, path: root } },
  ])
    expect(isNativeSettingsReply({ ok: true, value: { ...value, ...invalid } })).toBe(false);
});

test('storage reads require a store and do not accept a path', () => {
  const read = { method: 'settings.storage.read', generation: 12, expectedStoreId: 'store' };
  expect(isNativeSettingsRequest(read)).toBe(true);
  expect(decodeNativeRequest(read)).toEqual<unknown>(read);
  for (const invalid of [
    { ...read, path: '/' },
    { ...read, expectedStoreId: '' },
  ]) {
    expect(isNativeSettingsRequest(invalid)).toBe(false);
    expect(() => decodeNativeRequest(invalid)).toThrow();
  }
});

test('storage management accepts only typed identities and verified receipts', () => {
  const scope = { generation: 1, expectedStoreId: 'store' };
  const fingerprint = 'a'.repeat(64);
  const trees = {
    ...scope,
    method: 'settings.storage.deleteTrees',
    targets: [{ id: 'tree', fingerprint }],
  };
  const chats = {
    ...scope,
    method: 'settings.storage.deleteChats',
    revision: 0,
    targets: [{ id: 'chat' }],
  };
  for (const value of [
    trees,
    chats,
    { ...scope, method: 'settings.storage.trees', afterSeq: '0' },
    { ...scope, method: 'settings.storage.trees', afterSeq: 'disk-12' },
    { ...scope, method: 'settings.storage.inspect', commandId: 'tree' },
  ]) {
    expect(isNativeSettingsRequest(value)).toBe(true);
    expect(decodeNativeRequest(value)).toEqual<unknown>(value);
  }
  for (const value of [
    { ...trees, targets: chats.targets },
    { ...chats, targets: trees.targets },
    { ...trees, targets: [] },
    { ...chats, targets: [...chats.targets, ...chats.targets] },
    { ...trees, targets: [{ id: 'tree', fingerprint, path: '/tmp' }] },
    { ...trees, method: 'settings.storage.clear' },
    { ...chats, revision: -1 },
  ]) {
    expect(isNativeSettingsRequest(value)).toBe(false);
    expect(() => decodeNativeRequest(value)).toThrow();
  }
  const page = {
    kind: 'settings.storage.trees',
    storeId: 'store',
    rows: [{ commandId: 'tree', status: 'ready', path: '/tree', fingerprint }],
  };
  expect(isNativeSettingsReply({ ok: true, value: page })).toBe(true);
  expect(
    isNativeSettingsReply({
      ok: true,
      value: { ...page, rows: [{ ...page.rows[0], status: 'dirty' }] },
    }),
  ).toBe(false);
});

test('worktree batch confirms checked names once, rechecks sender and stops at an unknown outcome', async () => {
  const { manageStorage } = await import('../electron/caller/storage');
  const fingerprint = '1'.repeat(64);
  const scope = { generation: 1, expectedStoreId: 'store' };
  const request = {
    ...scope,
    method: 'settings.storage.deleteTrees' as const,
    targets: ['a', 'b', 'c'].map((id) => ({ id, fingerprint })),
  };
  const removed: string[] = [];
  const caller = {
    emit() {},
    assertGeneration: () => {},
    client: { serverInfo: { storeId: 'store' } },
    startupWorktree: async ({ operation, commandId }: { operation: string; commandId: string }) => {
      if (operation === 'storageInspect')
        return {
          attempts: [],
          storage: {
            storeId: 'store',
            rows: [{ commandId, path: `/worktrees/${commandId}`, status: 'ready', fingerprint }],
          },
        };
      removed.push(commandId);
      if (commandId === 'b') throw Error('lost_reply');
      return { attempts: [], storage: { storeId: 'store', rows: [], removed: commandId } };
    },
  } as unknown as Parameters<typeof manageStorage>[0];
  const check = () => {};
  expect(await manageStorage(caller, request, check, async () => false)).toMatchObject({
    phase: 'cancelled',
  });
  expect(removed).toEqual([]);
  let valid = true;
  expect(
    await manageStorage(
      caller,
      request,
      () => {
        if (!valid) throw Error('closed');
      },
      async () => {
        valid = false;
        return true;
      },
    ),
  ).toMatchObject({ phase: 'failed' });
  expect(removed).toEqual([]);
  expect(
    await manageStorage(caller, request, check, async (kind, labels) => {
      expect(kind).toBe('storage-trees');
      expect(labels).toEqual(['a', 'b', 'c']);
      return true;
    }),
  ).toMatchObject({ phase: 'unknown', applied: ['a'] });
  expect(removed).toEqual(['a', 'b']);
});

test('linked removal binds confirmation to the inspected title and path before retiring the session', async () => {
  const { manageStorage } = await import('../electron/caller/storage');
  const fingerprint = 'd'.repeat(64);
  const request = {
    generation: 1,
    expectedStoreId: 'store',
    method: 'settings.storage.deleteTrees' as const,
    targets: [{ id: 'tree', fingerprint }],
  };
  const events: unknown[] = [];
  let inspections = 0;
  const caller = {
    emit(event: unknown) {
      events.push(event);
    },
    assertGeneration() {},
    client: { serverInfo: { storeId: 'store', capabilities: ['sessions'] } },
    startupWorktree: async (input: { operation: string; deleteLinkedSession?: boolean }) => {
      if (input.operation === 'storageInspect') {
        inspections++;
        return {
          storage: {
            storeId: 'store',
            rows: [
              {
                commandId: 'tree',
                title: 'First chat',
                path: '/trees/first',
                status: 'ready',
                fingerprint,
              },
            ],
          },
        };
      }
      events.push([input.operation, input.deleteLinkedSession]);
      return {
        storage: {
          storeId: 'store',
          removed: 'tree',
          rows: [],
          deletedSession: { id: 'chat', workspaceId: 'project' },
        },
      };
    },
    acceptSessionDeletion(...args: string[]) {
      events.push(args);
    },
  } as unknown as Parameters<typeof manageStorage>[0];
  const run = (decision: boolean) =>
    manageStorage(
      caller,
      request,
      () => {},
      async (kind, labels) => {
        events.push([kind, ...labels]);
        return decision;
      },
    );
  const prompt = ['storage-linked-tree', 'First chat'];
  await manageStorage(
    caller,
    {
      generation: 1,
      expectedStoreId: 'store',
      method: 'settings.storage.inspect',
      commandId: 'tree',
    },
    () => {},
  );
  expect(await run(false)).toMatchObject({ phase: 'cancelled', applied: [] });
  expect(inspections).toBe(1);
  expect(events).toEqual([prompt]);
  expect(await run(true)).toMatchObject({ phase: 'applied', applied: ['tree'] });
  expect(inspections).toBe(2);
  expect(events).toEqual([
    prompt,
    prompt,
    {
      kind: 'settings.storage.removing',
      generation: 1,
      expectedStoreId: 'store',
      commandId: 'tree',
    },
    ['storageRemove', true],
    ['store', 'chat', 'project'],
  ]);
});
