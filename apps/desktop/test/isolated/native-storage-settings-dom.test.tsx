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
      sizes: { sessions: reads === 3 ? 0 : 1024, library: 0, worktrees: 0, other: 0 },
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
    await f.until(() => details().length === 1 && !refresh().disabled);
    expect(
      [...document.querySelectorAll('.storage-entry button')].map((button) => button.textContent),
    ).toEqual(['管理', '管理']);
    const labels = [...document.querySelectorAll<HTMLElement>('.storage-entry > span')];
    expect(labels.map((label) => label.textContent)).toEqual(['已归档聊天', '本地工作树']);
    for (const label of labels) {
      await act(async () => label.click());
      expect(category!.getAttribute('aria-pressed')).toBe('true');
    }
    expect(
      [...document.querySelectorAll('.storage-legend dt')].map((row) => row.textContent),
    ).toEqual(['会话', '资料空间', '工作树', '设置与其他']);

    expect(
      document.querySelector(
        '.settings-storage input, .storage-bar button, .storage-bar [role=slider]',
      ),
    ).toBeNull();
    expect(document.querySelector('.storage-total strong')?.textContent).toBe('1 KiB');
    expect(refresh().getAttribute('aria-label')).toBe('刷新');
    expect(details()[0]?.textContent).toContain('100%');
    await act(async () => refresh().click());
    expect(refresh().disabled).toBe(true);
    expect(details().length).toBe(1);
    await act(async () => resume());
    await f.until(() => !!document.querySelector('.settings-storage [role=alert]'));
    expect(details()[0]?.textContent).toContain('100%');
    await act(async () => refresh().click());
    await f.until(() => details()[0]?.textContent?.includes('—') === true);
    expect(document.querySelector('.settings-storage [role=alert]')).toBeNull();
    expect(reads).toBe(3);
    expect(document.querySelector('.settings-storage details')).toBeNull();
  } finally {
    await f.close();
  }
});

test('storage opens the archive settings page and selects its navigation item', async () => {
  const f = fixture({ sessionSidebar: true });
  const request = f.bridge.request.bind(f.bridge);
  let reads = 0;
  f.bridge.request = async (input) => {
    if (input.method === 'settings.storage.read')
      return {
        kind: 'settings.storage',
        storeId: 'store',
        sizes: { sessions: 1, library: 2, worktrees: 3, other: 4 },
      };
    if (input.method === 'settings.archive.read') {
      reads++;
      return {
        kind: 'settings.archive',
        storeId: 'store',
        revision: 3,
        canDelete: true,
        rows: [{ title: 'First', project: 'Kite', workspaceId: 'w', id: 'a' }],
      };
    }
    return request(input);
  };
  const click = async (selector: string) =>
    act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
  const nav = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('.native-settings-rail nav button')].find(
      (b) => b.textContent === name,
    )!;
  try {
    await f.render();
    await click('[aria-label="打开设置"]');
    await act(async () => nav('存储').click());
    expect(reads).toBe(0);
    const search = document.querySelector<HTMLInputElement>('[data-settings-search]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(f.dom.window.HTMLInputElement.prototype, 'value')!.set!.call(
        search,
        '存储',
      );
      search.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
    });
    expect(nav('归档')).toBeUndefined();
    await click('[data-manage="storageChats"]');
    expect(search.value).toBe('');
    expect(nav('归档').getAttribute('aria-pressed')).toBe('true');
    expect(nav('存储').getAttribute('aria-pressed')).toBe('false');
    expect(document.querySelector('.settings-storage, .storage-management')).toBeNull();
    expect(document.querySelector('.settings-archive .archive-search input')).toBeTruthy();
    await f.until(
      () =>
        document.querySelector('.settings-archive .settings-list-row-content strong')
          ?.textContent === 'First',
    );
    expect(reads).toBe(1);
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
        sizes: { sessions: 10, library: 20, worktrees: 2, other: 1 },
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

test('refresh ends once the list arrives, independently of slower Git checks, and recovers after failure', async () => {
  const f = fixture({ sessionSidebar: true }, false, 'http://localhost', true);
  const request = f.bridge.request.bind(f.bridge);
  const listing = Promise.withResolvers<void>();
  const inspection = Promise.withResolvers<void>();
  let checks = 0;
  const targets: string[] = [];
  let reads = 0;
  f.bridge.request = async (input) => {
    const page = { kind: 'settings.storage.trees' as const, storeId: 'store' };
    const row = { commandId: 'a', path: '/trees/a', workspaceId: 'w', project: 'Kite' };
    if (input.method === 'settings.storage.trees') {
      reads++;
      if (reads === 2) await listing.promise;
      if (reads === 3) throw Error('unavailable');
      return { ...page, rows: reads === 2 ? [{ ...row, status: 'checking' as const }] : [] };
    }
    if (input.method === 'settings.storage.inspect') {
      checks++;
      await inspection.promise;
      return { ...page, rows: [{ ...row, status: 'ready' as const, fingerprint: 'a'.repeat(64) }] };
    }
    if (input.method === 'settings.storage.deleteTrees') {
      targets.push(...input.targets.map((t) => t.id));
      return {
        kind: 'settings.storage.deletion',
        storeId: 'store',
        phase: 'cancelled',
        applied: [],
      };
    }
    return request(input);
  };
  try {
    await f.render();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="打开设置"]')!.click(),
    );
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('.native-settings-rail nav button')]
        .find((b) => b.textContent === '工作树')!
        .click(),
    );
    const button = document.querySelector<HTMLButtonElement>('.storage-actions button')!;
    const empty = document.querySelector('.storage-management > p[role="status"]');
    expect(empty?.textContent).toBe('暂无本地工作树');
    await act(async () => button.click());
    expect(button.disabled).toBe(true);
    expect(button.querySelector('[data-button-spinner][data-active]')).toBeTruthy();
    expect(empty?.isConnected).toBe(true);
    await act(async () => button.click());
    expect(reads).toBe(2);
    await act(async () => listing.resolve());
    const remove = document.querySelector<HTMLButtonElement>('.storage-management li button')!;
    expect(button.disabled).toBe(false);
    expect(remove.disabled).toBe(false);
    expect(document.querySelector('.storage-management [data-slot="spinner"]')).toBeNull();
    await act(async () => remove.click());
    expect(remove.getAttribute('aria-busy')).toBe('false');
    expect(remove.querySelector('svg')).not.toBeNull();
    expect(targets).toEqual([]);
    await act(async () => inspection.resolve());
    expect(checks).toBe(1);
    expect(targets).toEqual(['a']);
    expect(remove.disabled).toBe(false);
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(remove.isConnected).toBe(true);
    expect(remove.disabled).toBe(false);
    expect(document.querySelector('.storage-management [role="alert"]')).toBeTruthy();
    await act(async () => button.click());
    expect(remove.isConnected).toBe(false);
    expect(document.querySelector('.storage-management [role="alert"]')).toBeNull();
    expect(button.disabled).toBe(false);
  } finally {
    await f.close();
  }
});

test('running chats report a toast and deletion only affects the chosen checkout', async () => {
  const f = fixture({ sessionSidebar: true }, false, 'http://localhost', true);
  const request = f.bridge.request.bind(f.bridge);
  const confirmed = Promise.withResolvers<void>();
  const targets: string[][] = [];
  const fingerprint = 'a'.repeat(64);
  const trees = ['first', 'second', 'dirty', 'busy'].map((commandId) => ({
    commandId,
    workspaceId: commandId === 'busy' ? 'b' : 'a',
    project: 'Kite',
    title: `Chat ${commandId}`,
    path: `/trees/${commandId}`,
    status: 'checking' as const,
  }));
  f.bridge.request = async (input) => {
    const page = { kind: 'settings.storage.trees' as const, storeId: 'store' };
    if (input.method === 'settings.storage.trees') return { ...page, rows: trees };
    if (input.method === 'settings.storage.inspect') {
      const row = trees.find((item) => item.commandId === input.commandId)!;
      if (row.commandId === 'busy')
        return {
          ...page,
          rows: [
            {
              ...row,
              status: 'occupied' as const,
            },
          ],
        };
      return { ...page, rows: [{ ...row, status: 'ready' as const, fingerprint }] };
    }
    if (input.method === 'settings.storage.deleteTrees') {
      targets.push(input.targets.map((t) => t.id));
      const result = { kind: 'settings.storage.deletion' as const, storeId: 'store' };
      if (targets.length === 1) return { ...result, phase: 'cancelled', applied: [] };
      await confirmed.promise;
      return { ...result, phase: 'applied', applied: ['second'] };
    }
    return request(input);
  };
  const buttons = () => [
    ...document.querySelectorAll<HTMLButtonElement>(
      '.worktree-settings .settings-list-row-actions button',
    ),
  ];
  try {
    await f.render();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="打开设置"]')!.click(),
    );
    const tree = [
      ...document.querySelectorAll<HTMLButtonElement>('.native-settings-rail nav button'),
    ].find((b) => b.textContent === '工作树')!;
    await act(async () => tree.click());
    await f.until(() => buttons().length === 4 && !buttons()[1]!.disabled);
    expect(document.querySelector('.storage-management input,.storage-footer')).toBeNull();
    expect(buttons().every((b) => !b.disabled)).toBe(true);
    await act(async () => buttons()[3]!.click());
    expect(document.body.textContent).toContain('对应会话正在运行');
    expect(targets).toEqual([]);
    expect(document.querySelector('.storage-management [data-slot="spinner"]')).toBeNull();
    expect(document.querySelector<HTMLButtonElement>('.storage-actions button')!.disabled).toBe(
      false,
    );
    const groups = document.querySelectorAll<HTMLDetailsElement>('.tree-project');
    expect(groups).toHaveLength(2);
    expect(groups[0]!.querySelector('summary')!.textContent).toContain('3 个工作树');
    expect(groups[0]!.querySelector('strong')!.textContent).toBe('Chat first');
    expect(groups[0]!.querySelector('.tree-path')!.textContent).toBe('/trees/first');
    groups[1]!.querySelector('summary')!.click();
    expect(groups[1]!.open).toBe(false);
    expect(buttons()[1]!.getAttribute('aria-label')).toBe('删除 · /trees/second');
    await act(async () => buttons()[1]!.click());
    expect(buttons()).toHaveLength(4);
    await act(async () => buttons()[1]!.click());
    expect(buttons()[1]!.getAttribute('aria-busy')).toBe('false');
    await act(async () => buttons()[1]!.click());
    await act(async () => f.notifyTreeRemoval('first'));
    expect(document.querySelector('.storage-management [data-slot="spinner"]')).toBeNull();
    await act(async () => f.notifyTreeRemoval('second'));
    expect(buttons().map((b) => b.disabled)).toEqual([false, true, false, false]);
    expect(buttons()[1]!.getAttribute('aria-busy')).toBe('true');
    expect(targets).toEqual([['second'], ['second']]);
    await act(async () => confirmed.resolve());
    expect(buttons()).toHaveLength(3);
    expect(groups[1]!.open).toBe(false);
    expect(groups[0]!.querySelector('summary')!.textContent).toContain('2 个工作树');
    expect(buttons().map((b) => b.getAttribute('aria-label'))).toEqual([
      '删除 · /trees/first',
      '删除 · /trees/dirty',
      '删除 · /trees/busy',
    ]);
    expect(buttons().map((b) => b.disabled)).toEqual([false, false, false]);
  } finally {
    confirmed.resolve();
    await f.close();
  }
});

test('storage keeps the same layout while opening and the last snapshot when revisiting', async () => {
  const f = fixture({ sessionSidebar: true });
  const original = f.bridge.request.bind(f.bridge);
  const first = Promise.withResolvers<void>(),
    second = Promise.withResolvers<void>();
  let reads = 0;
  f.bridge.request = async (input) => {
    if (input.method !== 'settings.storage.read') return original(input);
    const call = ++reads;
    await (call === 1 ? first : second).promise;
    return {
      kind: 'settings.storage',
      storeId: input.expectedStoreId,
      sizes: { sessions: call * 1024, library: 0, worktrees: 0, other: 0 },
    };
  };
  const visit = async (label: string) =>
    act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('.native-settings-rail nav button')]
        .find((button) => button.textContent === label)!
        .click(),
    );
  const total = () => document.querySelector('.storage-total strong')?.textContent;
  try {
    await f.render();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="打开设置"]')!.click(),
    );
    await visit('存储');
    const legend = document.querySelector('.storage-legend');
    expect(legend?.querySelectorAll('dt')).toHaveLength(4);
    expect(total()).toBe('—');
    expect(document.querySelector('.settings-storage details')).toBeNull();
    await act(async () => first.resolve());
    expect(document.querySelector('.storage-legend')).toBe(legend);
    expect(total()).toBe('1 KiB');
    await visit('常规');
    await visit('存储');
    expect(reads).toBe(2);
    expect(total()).toBe('1 KiB');
    expect(document.querySelector('.settings-storage')?.getAttribute('aria-busy')).toBe('true');
    await act(async () => second.resolve());
    expect(total()).toBe('2 KiB');
  } finally {
    first.resolve();
    second.resolve();
    await f.close();
  }
});

test('reopening worktrees resumes only the pending row and observes settlement without another delete', async () => {
  const f = fixture({ sessionSidebar: true }, false, 'http://localhost', true);
  const request = f.bridge.request.bind(f.bridge);
  const finish = Promise.withResolvers<void>();
  let deletes = 0;
  let done = false;
  const trees = ['one', 'two'].map((commandId) => ({
    commandId,
    title: commandId,
    path: `/trees/${commandId}`,
    project: 'Project',
    workspaceId: 'w',
  }));
  f.bridge.request = async (input) => {
    const page = { kind: 'settings.storage.trees' as const, storeId: 'store' };
    if (input.method === 'settings.storage.trees')
      return {
        ...page,
        rows: trees.map((row) => ({
          ...row,
          status:
            deletes && row.commandId === 'one' ? ('removing' as const) : ('checking' as const),
        })),
      };
    if (input.method === 'settings.storage.inspect') {
      const row = trees.find((r) => r.commandId === input.commandId)!;
      if (row.commandId === 'one' && deletes)
        return { ...page, rows: done ? [] : [{ ...row, status: 'removing' as const }] };
      return { ...page, rows: [{ ...row, status: 'ready' as const, fingerprint: 'a'.repeat(64) }] };
    }
    if (input.method === 'settings.storage.deleteTrees') {
      deletes++;
      f.notifyTreeRemoval('one');
      await finish.promise;
      done = true;
      return {
        kind: 'settings.storage.deletion',
        storeId: 'store',
        phase: 'applied',
        applied: ['one'],
      };
    }
    return request(input);
  };
  const go = (name: string) =>
    act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('.native-settings-rail nav button')]
        .find((b) => b.textContent === name)!
        .click(),
    );
  const buttons = () => [
    ...document.querySelectorAll<HTMLButtonElement>('.storage-management li button'),
  ];
  try {
    await f.render();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="打开设置"]')!.click(),
    );
    await go('工作树');
    await act(async () => buttons()[0]!.click());
    expect(buttons()[0]!.getAttribute('aria-busy')).toBe('true');
    await go('常规');
    await go('工作树');
    expect(buttons().length).toBe(2);
    expect(buttons()[0]!.querySelector('[data-button-spinner][data-active]')).toBeTruthy();
    expect(buttons()[1]!.getAttribute('aria-busy')).toBe('false');
    expect(buttons()[0]!.disabled).toBe(true);
    await act(async () => {
      finish.resolve();
      await new Promise((r) => setTimeout(r, 850));
    });
    expect(deletes).toBe(1);
    expect(buttons().length).toBe(1);
    expect(buttons()[0]!.disabled).toBe(false);
    expect(document.querySelector('.tree-project summary')?.textContent).toContain('1 个工作树');
  } finally {
    finish.resolve();
    await f.close();
  }
});

test('unknown worktrees share one trailing group and are checked only on click', async () => {
  const f = fixture({ sessionSidebar: true }, false, 'http://localhost', true);
  const request = f.bridge.request.bind(f.bridge);
  const inspections: string[] = [];
  const deletions: string[] = [];
  const row = {
    commandId: 'known',
    project: 'Kite',
    workspaceId: 'kite',
    title: 'Known',
    path: '/trees/known',
    status: 'checking' as const,
  };
  f.bridge.request = async (input) => {
    const page = { kind: 'settings.storage.trees' as const, storeId: 'store' };
    if (input.method === 'settings.storage.trees')
      return input.afterSeq === '0'
        ? {
            ...page,
            rows: [
              {
                ...row,
                workspaceId: 'missing',
                project: '',
                title: 'Original',
                commandId: 'missing',
                path: '/trees/missing',
                status: 'unmanaged' as const,
              },
              row,
            ],
            next: 'disk-1',
          }
        : {
            ...page,
            rows: [{ commandId: 'disk-1', path: '/trees/other', status: 'unmanaged' as const }],
          };
    if (input.method === 'settings.storage.inspect') {
      inspections.push(input.commandId);
      return {
        ...page,
        rows: [
          {
            commandId: input.commandId,
            path: '/trees/other',
            status: 'ready' as const,
            fingerprint: 'a'.repeat(64),
          },
        ],
      };
    }
    if (input.method === 'settings.storage.deleteTrees') {
      deletions.push(...input.targets.map((t) => t.id));
      return {
        kind: 'settings.storage.deletion',
        storeId: 'store',
        phase: 'cancelled',
        applied: [],
      };
    }
    return request(input);
  };
  try {
    await f.render();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="打开设置"]')!.click(),
    );
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('.native-settings-rail nav button')]
        .find((b) => b.textContent === '工作树')!
        .click(),
    );
    const groups = document.querySelectorAll<HTMLDetailsElement>('.tree-project');
    expect(groups.length).toBe(2);
    const last = groups[1]!;
    expect(last.querySelector('summary')!.textContent).toBe('未知项目2 个工作树');
    expect([...last.querySelectorAll('strong')].map((el) => el.textContent)).toEqual([
      'Original',
      'other',
    ]);
    expect(last.querySelectorAll('button:disabled')).toHaveLength(0);
    expect(inspections).toEqual([]);
    await act(async () => last.querySelectorAll('button')[1]!.click());
    expect(inspections).toEqual(['disk-1']);
    expect(deletions).toEqual(['disk-1']);
    last.querySelector('summary')!.click();
    expect(last.open).toBe(false);
  } finally {
    await f.close();
  }
});
