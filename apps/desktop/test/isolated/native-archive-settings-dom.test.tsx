import { expect, test } from 'bun:test';
import { act } from 'react';
import type { ArchivedChat } from '../../src/native-bridge';
import { promptValue } from '../native-page-dom.fixture';
import { businessMethods, fixture } from './native-session-shell-dom.fixture';

function archiveFixture() {
  const f = fixture({
    sessionSidebar: true,
    worktreeNavigation: true,
    turnNotifications: true,
    saveDrafts: true,
  });
  const query = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
  async function enter() {
    await act(async () => query('[aria-label="打开设置"]').click());
    const category = [
      ...document.querySelectorAll<HTMLButtonElement>('.native-settings-rail nav button'),
    ].find((button) => button.textContent === '归档');
    await act(async () => category!.click());
  }
  const titles = () =>
    [...document.querySelectorAll('.archive-open')].map((row) => row.getAttribute('aria-label'));
  return { ...f, enter, button: query, titles };
}

test('archive reads only on demand, rejects mixed revisions and groups projectless and same-name projects separately', async () => {
  const f = archiveFixture();
  const request = f.bridge.request.bind(f.bridge);
  const rows: ArchivedChat[] = [
    { id: 'a', workspaceId: 'w', project: 'Project', title: 'First', updatedAt: Date.now() },
    { id: 'b', workspaceId: 'w2', project: 'Project', title: 'Second' },
    { id: 'c', workspaceId: 'projectless-shared', project: 'Shared', title: 'Third' },
    {
      id: 'd',
      workspaceId: 'projectless-00000000-0000-4000-8000-000000000001',
      project: 'Legacy',
      title: 'Fourth',
    },
  ];
  let calls = 0;
  f.bridge.request = async (input) => {
    if (input.method !== 'settings.archive.read') return request(input);
    calls++;
    const base = {
      kind: 'settings.archive' as const,
      storeId: 'store',
      canDelete: true,
      revision: 1,
    };
    if (calls === 1) return { ...base, storeId: 'foreign', rows };
    if (!input.offset) return { ...base, rows: rows.slice(0, 2), nextOffset: 50 };
    expect(input.revision).toBe(1);
    return { ...base, revision: calls === 3 ? 2 : 1, rows: rows.slice(2) };
  };
  try {
    await f.render();
    expect(f.query('[aria-label="工作台"]')).toBeNull();
    expect(calls).toBe(0);
    await f.enter();
    for (let i = 0; i < 2; i++) {
      await f.until(() => !!f.button('.settings-archive [role="alert"]'));
      expect(f.titles()).toEqual([]);
      await act(async () => f.button('.settings-archive [role="alert"] button').click());
    }
    await f.until(() => f.titles().length === 4);
    expect(f.titles()).toEqual(['First', 'Second', 'Third', 'Fourth']);
    expect(document.querySelectorAll('.archive-group')).toHaveLength(3);
    expect(f.button('.archive-group[aria-label="不关联项目"] small').textContent).toBe('2 个聊天');
    expect(document.querySelectorAll('.archive-row time')).toHaveLength(1);
    await act(async () => f.button('.archive-group-heading').click());
    expect(f.titles()).toEqual(['Second', 'Third', 'Fourth']);
    expect(calls).toBe(5);
  } finally {
    await f.close();
  }
});

test('archive keeps pending chats visible, opens without unarchiving and only removes a row on confirmed success', async () => {
  const f = archiveFixture();
  const request = f.bridge.request.bind(f.bridge);
  const base = { generation: 1, expectedStoreId: 'store' };
  const sidebar = (label: string) =>
    f.query(`.sidebar .session-row[aria-label="Session ${label}"]`);
  let deletes = 0;
  f.bridge.request = async (input) => {
    if (input.method === 'settings.archive.read') {
      const dir = await request({ method: 'directory', generation: 1 });
      if (!dir || !('workspaces' in dir)) throw Error('directory_unavailable');
      return {
        kind: 'settings.archive',
        storeId: dir.storeId,
        canDelete: true,
        revision: dir.sessionSidebar!.revision!,
        rows: dir.sessions
          .filter(({ id }) =>
            dir.sessionSidebar!.entries.some((r) => r.sessionId === id && r.archived),
          )
          .map(({ id, workspaceId, title }) => ({ id, workspaceId, title, project: workspaceId })),
      };
    }
    if (input.method === 'settings.archive.delete') {
      deletes++;
      return {
        kind: 'settings.archive.deletion',
        storeId: 'store',
        sessionId: input.sessionId,
        phase: 'cancelled',
      };
    }
    if (input.method !== 'settings.archive.restore') return request(input);
    const changed = await request({
      ...base,
      method: 'session.sidebar.change',
      sessionId: input.sessionId,
      change: {
        kind: 'batch',
        additionalIds: [],
        revision: input.revision,
        operation: { kind: 'archive', archived: false },
      },
    });
    if (!changed || !('workspaces' in changed)) throw Error('directory_unavailable');
    return {
      kind: 'settings.archive.restored',
      storeId: changed.storeId,
      revision: changed.sessionSidebar!.revision!,
      sessionId: input.sessionId,
    };
  };
  try {
    await f.render();
    await f.edit('保留这份会话草稿');
    await act(async () => {
      for (const sessionId of ['a', 'b'])
        await request({
          ...base,
          method: 'session.sidebar.change',
          sessionId,
          change: { kind: 'archive', archived: true },
        });
      f.setTurn('a', 'completed');
      f.setTurn('b', 'completed');
      f.setPendingInteractions('b', 1);
    });
    await f.until(
      () => !!sidebar('A') && sidebar('B')?.textContent?.includes('待用户输入') === true,
    );
    await f.enter();
    await f.until(() => f.titles().length === 2);
    await act(async () => f.button('.archive-open[aria-label="Session B"]').click());
    await f.ready('b');
    expect(f.button('.settings-archive')).toBeNull();
    expect(sidebar('A')).toBeNull();
    await f.enter();
    await f.until(() => f.titles().length === 2);
    await act(async () => f.button('.archive-open[aria-label="Session A"]').click());
    await f.ready('a');
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('保留这份会话草稿');
    await f.enter();
    await f.until(() => f.titles().length === 2);
    await act(async () => f.button('.archive-delete').click());
    expect(deletes).toBe(1);
    expect(f.titles()).toHaveLength(2);
    f.rejectNextSidebarWrite();
    const restore = async () =>
      act(async () => f.button('.archive-row [data-variant="secondary"]').click());
    await restore();
    await f.until(() => !!f.button('.archive-group [role="alert"]'));
    expect(f.titles()).toHaveLength(2);
    await restore();
    await f.until(() => f.titles().length === 1);
    await restore();
    await f.until(
      () => f.button('.settings-archive [role="status"]')?.textContent === '暂无归档会话',
    );
    expect(
      f.requests.filter((r) => businessMethods.has(r.method) && r.method !== 'draft.write'),
    ).toEqual([]);
  } finally {
    await f.close();
  }
});

test('first archive project menu opens inside Settings without a previous filter change', async () => {
  const f = archiveFixture();
  const request = f.bridge.request.bind(f.bridge);
  f.bridge.request = async (input) => {
    if (input.method !== 'settings.archive.read') return request(input);
    return {
      kind: 'settings.archive',
      storeId: 'store',
      canDelete: true,
      revision: 0,
      rows: [{ id: 'a', workspaceId: 'w', project: 'kite-code', title: 'Report' }],
    };
  };
  try {
    await f.render();
    await f.enter();
    await f.until(() => f.titles().length === 1);
    const menu = () => f.button('.settings-archive [aria-haspopup="menu"]');
    const choose = async (label: string) => {
      await act(async () => {
        menu().dispatchEvent(new window.MouseEvent('pointerdown', { button: 0, bubbles: true }));
      });
      const item = () =>
        [...document.querySelectorAll<HTMLElement>('[role="dialog"] [role="menuitem"]')].find(
          (node) => node.textContent === label,
        );
      await f.until(() => !!item());
      expect(item()?.closest('[role="dialog"]')).toBe(menu().closest('[role="dialog"]'));
      await act(async () => item()!.click());
      await f.until(() => menu().getAttribute('aria-expanded') === 'false');
      await act(
        async () => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())),
      );
    };
    expect(f.button('.settings-archive .native-settings-heading p')).toBeNull();
    await choose('收起分组');
    expect(f.titles()).toEqual([]);
    await choose('展开分组');
    expect(f.titles()).toEqual(['Report']);
    await choose('只显示此项目');
    expect(f.button('.archive-filter:last-child button').textContent).toContain('kite-code');
    await choose('所有项目');
    expect(f.button('.archive-filter:last-child button').textContent).toContain('所有项目');
  } finally {
    await f.close();
  }
});
