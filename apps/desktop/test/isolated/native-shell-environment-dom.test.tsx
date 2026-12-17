import { expect, test } from 'bun:test';
import { act } from 'react';
import { fixture } from './native-session-shell-dom.fixture';

test('a verified Shell worktree updates the selected environment without retargeting folder actions', async () => {
  const f = fixture({ active: false, workspaceGit: true, openFolder: async () => {} });
  const request = f.bridge.request.bind(f.bridge);
  f.bridge.request = async (input) => {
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
            shellExecutionEnvironment: { cwd: '/checkout-linked/src', branch: 'fix-linked' },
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
    expect(folder().textContent).toContain('/checkout-linked/src');
    expect(folder().disabled).toBe(true);
    expect(f.query('.summary-change-row')?.textContent).toContain('branch-a');
    expect(f.query('.summary-change-row')?.textContent).not.toContain('fix-linked');

    await f.click('b');
    await showSummary();
    await f.until(() => !!folder()?.textContent?.includes('/checkout-b'));
    expect(environment().textContent).not.toContain('fix-linked');
    expect(f.requests.some(({ method }) => method === 'workspace.openFolder')).toBe(false);
  } finally {
    await f.close();
  }
});
