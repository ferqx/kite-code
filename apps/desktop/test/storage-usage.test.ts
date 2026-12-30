import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeNativeRequest } from '../electron/decode-native-request';
import { createStorageReader } from '../electron/storage-usage';
import { isNativeSettingsReply, isNativeSettingsRequest } from '../src/native-settings-bridge';

test('profile sizes include journals, ignore directory links and rescan after completion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kite-storage-'));
  try {
    const read = createStorageReader(root);
    expect((await read()).sizes).toEqual({ database: 0, blobs: 0, desktop: 0, other: 0 });
    await mkdir(join(root, 'blobs', 'aa'), { recursive: true });
    await mkdir(join(root, 'desktop-private'));
    await symlink(join(root, 'desktop-private'), join(root, 'alias'), 'junction');
    for (const [name, size] of Object.entries({
      'core.db': 8,
      'core.db-wal': 3,
      'blobs/aa/object': 6,
      'desktop-private/data.sqlite': 4,
      'profile.json': 2,
    }))
      await writeFile(join(root, name), Buffer.alloc(size));
    const pending = read();
    expect(read()).toBe(pending);
    const stats = await pending;
    expect(stats.sizes).toEqual({ database: 11, blobs: 6, desktop: 4, other: 2 });
    expect(stats.capacity).toBeGreaterThan(0);
    const value = { kind: 'settings.storage', storeId: 'store', ...stats };
    expect(isNativeSettingsReply({ ok: true, value })).toBe(true);
    for (const invalid of [
      { path: root },
      { available: stats.free + 1 },
      { sizes: { ...stats.sizes, other: -1 } },
      { sizes: { ...stats.sizes, path: root } },
    ])
      expect(isNativeSettingsReply({ ok: true, value: { ...value, ...invalid } })).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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

test('worktree batch confirms checked paths once, rechecks sender and stops at an unknown outcome', async () => {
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
      expect(labels).toEqual(['/worktrees/a', '/worktrees/b', '/worktrees/c']);
      return true;
    }),
  ).toMatchObject({ phase: 'unknown', applied: ['a'] });
  expect(removed).toEqual(['a', 'b']);
});
