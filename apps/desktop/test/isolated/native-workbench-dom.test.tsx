import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeDirectory } from '../../src/native-bridge';
import { promptValue } from '../native-page-dom.fixture';
import { businessMethods, fixture } from './native-session-shell-dom.fixture';

test('workbench rejects a foreign directory and retries the complete read beyond sidebar pages', async () => {
  const f = fixture({ sessionSidebar: true, worktreeNavigation: true });
  const request = f.bridge.request.bind(f.bridge);
  let full: NativeDirectory | undefined;
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  let reads = 0;
  f.bridge.request = async (input) => {
    if (input.method === 'directory.search') {
      if (!full) throw Error('missing_directory');
      if (++reads === 1) {
        first.resolve();
        return { ...full, storeId: 'another-store' };
      }
      second.resolve();
      return full;
    }
    const result = await request(input);
    if (!result) return result;
    const value = 'directory' in result ? result.directory : 'workspaces' in result ? result : null;
    if (!value) return result;
    full = value;
    const directory = {
      ...full,
      sessions: full.sessions.slice(0, 1),
      paging: {
        revision: 1,
        workspacesMore: false,
        workspaces: full.workspaces.map(({ id }) => ({ workspaceId: id, more: true })),
      },
    };
    return 'workspaces' in result ? directory : { ...result, directory };
  };
  const button = (label: string) =>
    [...f.host.querySelectorAll('button')].find((item) => item.textContent === label)!;
  try {
    await f.render();
    expect(reads).toBe(0);
    await act(async () => button('工作台').click());
    await act(async () => first.promise);
    expect(f.query('.workbench-error')).not.toBeNull();
    expect(f.host.querySelectorAll('.workbench-item')).toHaveLength(1);
    expect(f.query<HTMLButtonElement>('.workbench-item').disabled).toBe(true);
    await act(async () => f.query<HTMLButtonElement>('.workbench-error button').click());
    await act(async () => second.promise);
    expect(f.host.querySelectorAll('.workbench-item')).toHaveLength(2);
    expect(f.query('.workbench-error')).toBeNull();
    expect(reads).toBe(2);
  } finally {
    await f.close();
  }
});

test('workbench keeps active and waiting roots visible, preserves drafts, and restores archived rows after a rejected batch', async () => {
  const f = fixture({ sessionSidebar: true, worktreeNavigation: true, turnNotifications: true });
  const button = (label: string) =>
    [...f.host.querySelectorAll('button')].find((item) => item.textContent === label)!;
  const choose = async (label: string) => {
    await act(async () =>
      button('整理').dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      ),
    );
    const item = () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (node) => node.textContent === label,
      );
    await f.until(() => !!item());
    await act(async () => item()!.click());
  };
  const select = async (id: string) =>
    act(async () => f.query<HTMLInputElement>(`[aria-label="选择会话「Session ${id}」"]`).click());
  const sidebar = (id: string) => f.query(`.sidebar .session-row[aria-label="Session ${id}"]`);
  try {
    await f.render();
    await f.edit('保留这份会话草稿');
    await act(async () => button('工作台').click());
    await f.until(() => f.host.querySelectorAll('.workbench-item').length === 2);
    expect(f.query('.workbench-section').textContent).toContain('Worktree project');
    expect(f.query('.workbench-section').textContent).toContain('Workspace');
    expect(f.query('.workbench-section h2').textContent).toBe('正在推进');
    expect(button('整理').disabled).toBe(true);
    await select('A');
    await select('B');
    f.rejectNextSidebarWrite();
    await choose('归档');
    await f.until(() => !button('整理')?.disabled);
    expect(f.host.querySelectorAll('.workbench-row input:checked')).toHaveLength(2);
    expect(f.query('.workbench-section').textContent).not.toContain('已归档');
    await choose('归档');
    await f.until(() => button('整理').disabled);
    expect(f.query('.workbench-section').textContent).toContain('已归档');
    expect(sidebar('A')).not.toBeNull();
    expect(sidebar('B')).not.toBeNull();
    await act(async () => {
      f.setTurn('a', 'completed');
      f.setTurn('b', 'completed');
      f.setPendingInteractions('b', 1);
    });
    await f.until(
      () => !sidebar('A') && sidebar('B')?.textContent?.includes('待用户输入') === true,
    );
    expect(f.host.querySelectorAll('.workbench-item')).toHaveLength(1);
    await act(async () => button('已归档').click());
    await f.until(() => f.host.querySelectorAll('.workbench-item').length === 2);
    await select('A');
    await select('B');
    await choose('恢复归档');
    await f.until(() => button('整理').disabled && !!sidebar('A') && !!sidebar('B'));
    expect(f.query('.workbench-empty').textContent).toBe('暂无归档会话');
    await act(async () => button('全部会话').click());
    await act(async () => f.query<HTMLButtonElement>('.workbench-item').click());
    await f.ready('b');
    await f.click('a');
    await f.ready('a');
    expect(promptValue(f.query('.composer [role="textbox"]'))).toBe('保留这份会话草稿');
    expect(
      f.requests.filter(
        (request) => businessMethods.has(request.method) && request.method !== 'draft.write',
      ),
    ).toEqual([]);
    expect(
      f.requests.filter((request) => request.method === 'session.sidebar.change'),
    ).toHaveLength(3);
  } finally {
    await f.close();
  }
});
