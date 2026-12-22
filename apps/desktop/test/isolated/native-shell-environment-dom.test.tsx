import { expect, test } from 'bun:test';
import { act } from 'react';
import { decodeNativeRequest } from '../../electron/decode-native-request';
import { fixture } from './native-session-shell-dom.fixture';

test('a verified Shell worktree binds the summary, changes and folder to one checkout', async () => {
  const f = fixture({ active: false, workspaceGit: true, openFolder: async () => {} });
  const checkout = `activity-${'a'.repeat(64)}` as const;
  const rootUri = 'file:///checkout-linked';
  const pending = Promise.withResolvers<void>();
  const snapshots: string[] = [];
  const observer = new f.dom.window.MutationObserver(() => {
    if (f.query('.summary-folder-row')?.textContent?.includes('/checkout-linked'))
      snapshots.push(f.query('.summary-change-row')?.textContent ?? '');
  });
  observer.observe(f.host, { subtree: true, childList: true, characterData: true });
  const request = f.bridge.request.bind(f.bridge);
  f.bridge.request = async (input) => {
    if (input.method === 'workspaceChanges.list' && input.side === checkout) {
      await pending.promise;
      return {
        kind: 'workspaceChanges.page',
        readId: input.readId,
        side: input.side,
        scope: {
          generation: 1,
          viewSelection: input.viewSelection,
          storeId: 'store',
          sessionId: 'a',
          workspaceId: 'w',
        },
        executionRootUri: rootUri,
        executionRootRevision: checkout,
        repository: true,
        branch: 'fix-linked',
        truncated: false,
        totalCount: 1,
        entries: [
          {
            path: 'example.txt',
            changeId: 'file',
            untracked: true,
            indexStatus: '?',
            worktreeStatus: '?',
          },
        ],
        lineTotals: { added: 1, removed: 0 },
      };
    }
    if (input.method === 'workspaceChanges.close') return null;
    const result = await request(input);
    if (input.method === 'messages' && result && 'messages' in result) {
      return {
        ...result,
        messages: result.messages.map((message) =>
          message.id === 'm-a'
            ? { ...message, role: 'tool' as const, sourceIds: ['shell-a'] }
            : message,
        ),
      };
    }
    if (
      input.method === 'toolMessages.list' &&
      result &&
      'kind' in result &&
      result.kind === 'toolMessages.page' &&
      input.messageIds.includes('m-a')
    ) {
      return {
        ...result,
        entries: [
          {
            messageId: 'm-a',
            executionId: 'shell-a',
            definitionId: 'shell.execute',
            definitionVersion: '1',
            status: 'succeeded',
            resultRevision: '1',
            shellExecutionEnvironment: {
              cwd: '/checkout-linked',
              branch: 'fix-linked',
              checkout,
              rootUri,
            },
          },
        ],
      };
    }
    return result;
  };
  const showSummary = async () => {
    const open = f.query<HTMLButtonElement>('[aria-label="显示会话摘要"]');
    if (open) await act(async () => open.click());
  };
  const environment = () => f.query('.summary-environment-rows');
  const folder = () => f.query<HTMLButtonElement>('.summary-folder-row');
  try {
    await f.render();
    await showSummary();
    await f.until(() => !!environment()?.textContent?.includes('fix-linked'));
    expect(folder().textContent).toContain('/checkout-linked');
    expect(folder().disabled).toBe(false);
    expect(f.query('.summary-change-row')?.textContent).toContain('fix-linked');
    expect(f.query('.summary-change-row')?.textContent).not.toContain('branch-a');
    await act(async () => pending.resolve());
    await f.until(() => !!f.query('.summary-change-row')?.textContent?.includes('1 个变更文件'));
    expect(f.query('.summary-change-row')?.textContent).not.toContain('branch-a');
    expect(f.query('.summary-change-row')?.textContent).toContain('fix-linked');
    await act(async () => folder().click());
    expect(f.requests).toContainEqual(
      expect.objectContaining({ method: 'workspace.openFolder', executionRootRevision: checkout }),
    );
    await f.click('b');
    await showSummary();
    await f.until(() => !!folder()?.textContent?.includes('/checkout-b'));
    expect(environment().textContent).not.toContain('fix-linked');
    expect(f.query('.summary-change-row')?.textContent).toContain('branch-b');
    await f.click('a');
    await showSummary();
    await f.until(() => !!f.query('.summary-change-row')?.textContent?.includes('1 个变更文件'));
    expect(folder().textContent).toContain('/checkout-linked');
    expect(snapshots.some((text) => text.includes('branch-a') || text.includes('branch-b'))).toBe(
      false,
    );
  } finally {
    pending.resolve();
    observer.disconnect();
    await f.close();
  }
});

test('a delayed selection snapshot cannot fold another project or put it back into loading', async () => {
  const f = fixture({ manageSessions: true });
  const request = f.bridge.request.bind(f.bridge);
  const paged = (directory: import('../../src/native-bridge').NativeDirectory, stale: boolean) => ({
    ...directory,
    workspaces: [{ id: 'other', name: 'Other', rootUri: 'file:///other' }, ...directory.workspaces],
    sessions: stale
      ? directory.sessions
      : [
          {
            ...directory.sessions[0]!,
            id: 'other-session',
            workspaceId: 'other',
            title: 'Other chat',
          },
          ...directory.sessions,
        ],
    paging: {
      revision: stale ? 1 : 2,
      workspacesMore: false,
      workspaces: (stale ? ['w'] : ['other', 'w']).map((workspaceId) => ({
        workspaceId,
        more: false,
      })),
    },
  });
  f.bridge.request = async (input) => {
    const value = await request(input);
    if (value && 'workspaces' in value) return paged(value, false);
    if (value && 'directory' in value && value.directory)
      return {
        ...value,
        directory: paged(value.directory, input.method === 'select' && input.sessionId === 'b'),
      };
    return value;
  };
  try {
    await f.render();
    const other = f.query('[data-workspace-id="other"]')!;
    const row = other.querySelector('.session-row');
    expect(row).toBeTruthy();
    await f.click('b');
    await f.ready('b');
    expect(other.querySelector('.session-row') === row).toBe(true);
    expect(other.querySelector('[data-slot="spinner"]')).toBeNull();
    expect(other.querySelector('.sidebar-fold')?.getAttribute('data-state')).toBe('open');
  } finally {
    await f.close();
  }
});

test('committed root changes retire earlier Shell activity without another run and after reopening', async () => {
  const f = fixture({
    active: false,
    workspaceGit: true,
    openFolder: async () => {},
  });
  const checkout = `activity-${'a'.repeat(64)}` as const;
  const request = f.bridge.request.bind(f.bridge);
  let epoch = '1';
  f.bridge.request = async (input) => {
    const result = await request(input);
    if (result && 'selection' in result && result.selection?.session.id === 'a') {
      const git = result.selection.workspaceGit!;
      return {
        ...result,
        selection: {
          ...result.selection,
          workspaceGit: {
            ...git,
            branch: epoch === '1' ? 'linked-root' : 'source-root',
            executionRootUri: epoch === '1' ? git.executionRootUri : 'file:///workspace',
            executionRootRevision: `root-${epoch}`,
            executionRootEpoch: epoch,
          },
        },
      };
    }
    if (input.method === 'messages' && result && 'messages' in result)
      return {
        ...result,
        messages: result.messages.map((message) =>
          message.id === 'm-a'
            ? { ...message, role: 'tool' as const, sourceIds: ['prior-shell'] }
            : message,
        ),
      };
    if (
      input.method === 'toolMessages.list' &&
      input.messageIds.includes('m-a') &&
      result &&
      'kind' in result &&
      result.kind === 'toolMessages.page'
    )
      return {
        ...result,
        entries: [
          {
            messageId: 'm-a',
            executionId: 'prior-shell',
            executionRootEpoch: '1',
            definitionId: 'shell.execute',
            definitionVersion: '1',
            status: 'succeeded',
            resultRevision: '1',
            shellExecutionEnvironment: {
              cwd: '/checkout-linked-activity',
              branch: 'prior-shell-branch',
              checkout,
              rootUri: 'file:///checkout-linked-activity',
            },
          },
        ],
      };
    return result;
  };
  const show = async () => {
    const open = f.query<HTMLButtonElement>('[aria-label="显示会话摘要"]');
    if (open) await act(async () => open.click());
  };
  const environment = () => f.query('.summary-folder-row')?.textContent ?? '';
  const changeSummary = () => f.query('.summary-change-row')?.textContent ?? '';
  try {
    await f.render();
    await show();
    await f.until(() => environment().includes('/checkout-linked-activity'));
    expect(f.host.textContent).not.toContain('切换工作树');
    expect(f.host.textContent).not.toContain('回到项目目录');
    await act(async () => {
      epoch = '2';
      f.refresh(false);
    });
    await f.until(
      () => environment().includes('/workspace') && changeSummary().includes('source-root'),
    );
    expect(environment()).not.toContain('/checkout-linked-activity');
    expect(changeSummary()).not.toContain('prior-shell-branch');
    expect(f.requests.some(({ method }) => method === 'caller.submit')).toBe(false);
    await f.click('b');
    await f.click('a');
    await show();
    await f.until(
      () => environment().includes('/workspace') && changeSummary().includes('source-root'),
    );
    expect(environment()).not.toContain('/checkout-linked-activity');
  } finally {
    await f.close();
  }
});

test('former manual Worktree switches are not accepted over Desktop IPC', () => {
  for (const target of ['source', 'worktree']) {
    expect(() =>
      decodeNativeRequest({
        method: 'workspace.worktreeHandoff',
        generation: 1,
        viewSelection: 1,
        target,
      }),
    ).toThrow('invalid_native_request');
  }
});
