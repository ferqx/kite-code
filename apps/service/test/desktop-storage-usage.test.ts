import { expect, test } from 'bun:test';
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStorageReader } from '../src/desktop-storage-usage';

test('storage attributes shared files to the visible library once, without following links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kite-storage-'));
  try {
    const hash = 'a'.repeat(64),
      input = 'b'.repeat(64);
    const before: [string, string, string] = ['', 'session', 'delivery/1'];
    let visible = true;
    const runtime = {
      listOutputLibrary: async (query: { before?: unknown; includeContentHash?: boolean }) => {
        expect(query.includeContentHash).toBe(true);
        return {
          storeId: 'store',
          items: visible ? [{ contentHash: hash }] : [],
          ...(!query.before ? { next: before } : {}),
        };
      },
      listStartupWorktrees: async () => [],
    } as unknown as Parameters<typeof createStorageReader>[1];
    const read = createStorageReader(root, runtime, 'owner');
    expect((await read('store')).sizes).toEqual({
      sessions: 0,
      library: 0,
      worktrees: 0,
      other: 0,
    });
    for (const path of ['blobs/aa', 'blobs/bb', 'desktop-private'])
      await mkdir(join(root, path), { recursive: true });
    await symlink(join(root, 'desktop-private'), join(root, 'alias'), 'junction');
    for (const [name, size] of Object.entries({
      'core.db': 8,
      'core.db-wal': 3,
      [`blobs/aa/${hash}`]: 6,
      [`blobs/bb/${input}`]: 5,
      'desktop-private/data.sqlite': 4,
      'profile.json': 2,
    }))
      await writeFile(join(root, name), Buffer.alloc(size));
    await link(join(root, 'profile.json'), join(root, 'duplicate'));
    const pending = read('store');
    expect(read('store')).toBe(pending);
    const stats = await pending;
    expect(stats).not.toHaveProperty('capacity');
    expect(stats.sizes).toEqual({ sessions: 16, library: 6, worktrees: 0, other: 6 });
    visible = false;
    expect((await read('store')).sizes).toEqual({
      sessions: 22,
      library: 0,
      worktrees: 0,
      other: 6,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
