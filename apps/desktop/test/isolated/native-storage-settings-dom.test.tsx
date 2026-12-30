import { expect, test } from 'bun:test';
import { act } from 'react';
import { fixture } from './native-session-shell-dom.fixture';

test('storage loads on demand, retains metrics on refresh and rejects a stale store before retry', async () => {
  const f = fixture({ sessionSidebar: true });
  const original = f.bridge.request.bind(f.bridge);
  let reads = 0;
  let resume = () => {};
  f.bridge.request = async (input) => {
    if (input.method !== 'settings.storage.read') return original(input);
    reads++;
    if (reads === 2)
      await new Promise<void>((resolve) => {
        resume = resolve;
      });
    return {
      kind: 'settings.storage',
      storeId: reads === 2 ? 'foreign' : input.expectedStoreId,
      capacity: 4096,
      free: 2048,
      available: 1024,
      sizes: { database: reads === 3 ? 0 : 1024, blobs: 0, desktop: 0, other: 0 },
    };
  };
  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
  const refresh = () => button('.storage-total button');
  const details = () => document.querySelectorAll('.settings-storage dl');
  try {
    await f.render();
    await act(async () => button('[aria-label="打开设置"]').click());
    expect(reads).toBe(0);
    const category = [
      ...document.querySelectorAll<HTMLButtonElement>('.native-settings-rail nav button'),
    ].find((b) => b.textContent === '存储');
    await act(async () => category!.click());
    await f.until(() => details().length === 2);
    expect(document.querySelectorAll('.storage-entry button')).toHaveLength(2);
    expect(
      document.querySelector(
        '.settings-storage input, .storage-bar button, .storage-bar [role=slider]',
      ),
    ).toBeNull();
    expect(document.querySelector('.storage-total strong')?.textContent).toBe('1 KiB');
    expect(refresh().getAttribute('aria-label')).toBe('刷新');
    const volume = document.querySelector<HTMLDetailsElement>('.storage-volume')!;
    expect(volume.open).toBe(false);
    await act(async () => button('.storage-volume summary').click());
    expect(volume.open).toBe(true);
    expect(details()[1]?.textContent).toContain('50%');
    expect(details()[1]?.textContent).toContain('保留空间');
    expect(details()[0]?.textContent).toContain('100%');
    await act(async () => refresh().click());
    expect(refresh().disabled).toBe(true);
    expect(details().length).toBe(2);
    await act(async () => resume());
    await f.until(() => !!document.querySelector('.settings-storage [role=alert]'));
    expect(details()[0]?.textContent).toContain('100%');
    await act(async () => refresh().click());
    await f.until(() => details()[0]?.textContent?.includes('—') === true);
    expect(document.querySelector('.settings-storage [role=alert]')).toBeNull();
    expect(reads).toBe(3);
    expect(volume.open).toBe(true);
  } finally {
    await f.close();
  }
});

test('storage chat selection is empty initially and survives cancellation, then refreshes once after deletion', async () => {
  const f = fixture({ sessionSidebar: true });
  const request = f.bridge.request.bind(f.bridge);
  let attempts = 0,
    reads = 0;
  let chats = ['first', 'second', 'third'];
  f.bridge.request = async (input) => {
    if (input.method === 'settings.storage.read') {
      reads++;
      return {
        kind: 'settings.storage',
        storeId: 'store',
        capacity: 4096,
        free: 1024,
        available: 1024,
        sizes: { database: 1, blobs: 2, desktop: 3, other: 4 },
      };
    }
    if (input.method === 'settings.archive.read')
      return {
        kind: 'settings.archive',
        storeId: 'store',
        revision: 3,
        canDelete: true,
        rows: chats.map((id) => ({ title: id, project: 'Kite', workspaceId: 'w', id })),
      };
    if (input.method === 'settings.storage.deleteChats') {
      expect(input.revision).toBe(3);
      expect(input.targets).toEqual([{ id: 'first' }, { id: 'third' }]);
      attempts++;
      if (attempts === 1)
        return {
          kind: 'settings.storage.deletion',
          storeId: 'store',
          applied: [],
          phase: 'cancelled',
        };
      chats = ['second'];
      return {
        kind: 'settings.storage.deletion',
        storeId: 'store',
        applied: ['first', 'third'],
        phase: 'applied',
      };
    }
    return request(input);
  };
  const click = async (selector: string) =>
    act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
  const boxes = () => [...document.querySelectorAll<HTMLInputElement>('.storage-management input')];
  try {
    await f.render();
    await click('[aria-label="打开设置"]');
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('.native-settings-rail nav button')]
        .find((b) => b.textContent === '存储')!
        .click(),
    );
    await click('[data-manage="storageChats"]');
    await f.until(() => boxes().length === 3);
    expect(document.querySelector<HTMLButtonElement>('.storage-footer button')!.disabled).toBe(
      true,
    );
    await act(async () => boxes()[0]!.click());
    await act(async () => boxes()[2]!.click());
    await click('.storage-footer button');
    expect(boxes().map((b) => b.checked)).toEqual([true, false, true]);
    await click('.storage-footer button');
    await f.until(() => boxes().length === 1);
    expect(attempts).toBe(2);
    expect(reads).toBe(2);
    expect(boxes()[0]!.checked).toBe(false);
    await click('.storage-actions button');
    expect(document.activeElement).toBe(document.querySelector('[data-manage="storageChats"]'));
  } finally {
    await f.close();
  }
});

test('Manage local worktrees opens the same settings page as the worktree navigation item', async () => {
  const f = fixture({ sessionSidebar: true }, false, 'http://localhost', true);
  const request = f.bridge.request.bind(f.bridge);
  let lists = 0,
    folders = 0;
  f.bridge.request = async (input) => {
    if (input.method === 'directory') {
      const reply = await request(input);
      return reply && 'workspaces' in reply ? { ...reply, canConfigureWorktrees: true } : reply;
    }
    if (input.method === 'settings.storage.read')
      return {
        kind: 'settings.storage',
        storeId: 'store',
        capacity: 100,
        free: 20,
        available: 18,
        sizes: { database: 10, blobs: 20, desktop: 2, other: 1 },
      };
    if (input.method === 'settings.general.worktree.read') {
      folders++;
      return {
        kind: 'settings.general.worktree',
        storeId: 'store',
        customDirectory: null,
        defaultDirectory: '/profile/worktrees',
      };
    }
    if (input.method === 'settings.storage.trees') {
      lists++;
      return { kind: 'settings.storage.trees', storeId: 'store', rows: [] };
    }
    return request(input);
  };
  const nav = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('.native-settings-rail nav button')].find(
      (b) => b.textContent === text,
    )!;
  try {
    await f.render();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="打开设置"]')!.click(),
    );
    await act(async () => nav('存储').click());
    expect(lists).toBe(0);
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[data-manage="storageTrees"]')!.click(),
    );
    expect(nav('工作树').getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('.settings-storage')).toBeNull();
    expect(document.querySelector('.worktree-settings .settings-worktree-controls')).toBeTruthy();
    expect(document.querySelector('.worktree-settings .storage-management')?.textContent).toContain(
      '暂无本地工作树',
    );
    expect([lists, folders]).toEqual([1, 1]);
    await act(async () => nav('常规').click());
    await act(async () => nav('工作树').click());
    expect(document.querySelectorAll('.worktree-settings .storage-management')).toHaveLength(1);
    expect([lists, folders]).toEqual([2, 2]);
  } finally {
    await f.close();
  }
});
