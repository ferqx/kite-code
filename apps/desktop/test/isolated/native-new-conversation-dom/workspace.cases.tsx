import { expect, test } from 'bun:test';
import type { Execution, Message, Run } from '@kite-ai/client';
import { act } from 'react';
import { markdownMarkup } from '../../../../../packages/ui/test/markdown-dom.fixture';
import type { NativeBridge, NativeRequest, NativeResult } from '../../../src/native-bridge';
import { readNativeRecommendedModel } from '../../../src/native-model-preference';
import { nextDesktopPresentation, promptValue } from '../../native-page-dom.fixture';
import { chatRunConfiguration, fixture, NativeDesktop } from './fixture';

export function registerWorkspaceTests() {
  test('Windows retries an interrupted startup read once and keeps a failed offer actionable', async () => {
    const f = fixture(false, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    f.host.documentElement.dataset.platform = 'windows';
    let reads = 0;
    let attempts = 0;
    bridge.request = async (input) => {
      if (input.method === 'settings.general.sandbox.read') {
        if (++reads === 1) throw Error('temporarily unavailable');
        return { kind: 'settings.general.sandbox', status: 'offer' };
      }
      if (input.method === 'settings.general.sandbox.enable') {
        if (++attempts === 1) throw Error('setup failed');
        return { kind: 'settings.general.sandbox', status: 'ready' };
      }
      return request(input);
    };
    const focus = () =>
      act(async () => {
        f.dom.window.dispatchEvent(new f.dom.window.Event('focus'));
      });
    const notice = () => f.host.querySelector('.new-conversation-sandbox');
    try {
      await act(async () => f.root.render(<NativeDesktop nativeWindow />));
      expect(attempts).toBe(0);
      await focus();
      expect(attempts).toBe(1);
      await focus();
      expect(attempts).toBe(1);
      await act(async () => notice()!.querySelector('button')!.click());
      expect(attempts).toBe(2);
      expect(notice()).toBeNull();
    } finally {
      await f.close();
    }
  });

  test('Windows sandbox notice shares the project row and dismissing it keeps the menu and draft', async () => {
    const f = fixture(false, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    f.host.documentElement.dataset.platform = 'windows';
    let calls = 0;
    const activation = Promise.withResolvers<void>();
    bridge.request = async (input) => {
      if (input.method === 'settings.general.sandbox.enable') {
        calls++;
        await activation.promise;
        return { kind: 'settings.general.sandbox', status: 'hidden' };
      }
      if (input.method === 'settings.general.sandbox.read')
        return { kind: 'settings.general.sandbox', status: 'hidden' };
      return request(input);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop nativeWindow />));
      const row = f.host.querySelector('.new-conversation-context')!;
      const notice = () => row.querySelector('.new-conversation-sandbox');
      expect(row.querySelector('[aria-label="项目"]')).not.toBeNull();
      expect(row.lastElementChild).toBe(notice());
      expect(notice()?.getAttribute('data-slot')).toBe('alert');
      expect(notice()?.querySelector('[data-slot="alert-description"]')?.textContent).toBe(
        '启用沙箱守护系统安全',
      );
      const input = f.input()!;
      await f.edit('未发送的草稿');
      const allow = notice()!.querySelector<HTMLButtonElement>(
        '[data-slot="alert-action"] button',
      )!;
      expect(allow.textContent).toBe('启用');
      expect(allow.getAttribute('aria-describedby')).toBe(
        notice()!.querySelector('[data-slot="alert-description"]')!.id,
      );
      expect(allow.dataset.size).toBe('xs');
      await act(async () => allow.click());
      expect(allow.disabled).toBe(true);
      await act(async () => allow.click());
      expect(calls).toBe(1);
      await act(async () => activation.resolve());
      expect(allow.disabled).toBe(false);
      const dismiss = notice()!.querySelector<HTMLButtonElement>(
        '[data-slot="alert-action"] [aria-label="关闭提示"]',
      )!;
      await act(async () => dismiss.click());
      await act(async () => {
        f.dom.window.dispatchEvent(new f.dom.window.Event('focus'));
      });
      expect(notice()).toBeNull();
      expect(f.input()).toBe(input);
      expect(promptValue(input)).toBe('未发送的草稿');
      expect(calls).toBe(1);
      expect(f.calls.some((call) => call.method === 'permission.mode')).toBe(false);
      await act(async () => {
        f.host
          .querySelector('[data-permission-trigger]')!
          .dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
          );
      });
      expect(f.host.querySelector('.permission-menu-requirement')).toBeNull();
    } finally {
      await f.close();
    }
  });

  test.each([
    'notice',
    'menu',
  ])('Windows sandbox setup via %s respects the new draft choice', async (source) => {
    const f = fixture(false, true, 'accept_edits', { withoutSelection: true });
    Object.assign(f.dom.window.kiteNative!, {
      confirmFullPermission: async () => true,
      cancelFullPermissionConfirmation() {},
    });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    f.host.documentElement.dataset.platform = 'windows';
    const checked = Promise.withResolvers<void>();
    let ready = false;
    bridge.request = async (input) => {
      if (input.method === 'settings.general.sandbox.read') {
        await checked.promise;
        return { kind: 'settings.general.sandbox', status: ready ? 'ready' : 'hidden' };
      }
      if (input.method === 'settings.general.sandbox.enable') {
        ready = true;
        return { kind: 'settings.general.sandbox', status: 'ready' };
      }
      return request(input);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop nativeWindow />));
      const notice = () => f.host.querySelector('.new-conversation-sandbox');
      expect(notice()).toBeNull();
      await act(async () => checked.resolve());
      const input = f.input();
      const permission = () =>
        f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
      async function choose(index: number) {
        await act(async () => {
          permission().focus();
          permission().dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
          );
        });
        await act(async () =>
          f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[index]!.click(),
        );
      }
      expect(notice()).not.toBeNull();
      await choose(2);
      expect(permission().textContent).toBe('完全访问');
      await choose(0);
      expect(permission().textContent).toBe('工作区内修改');
      if (source === 'menu') await choose(1);
      else await act(async () => notice()!.querySelector('button')!.click());
      expect(ready).toBe(source !== 'menu');
      expect(permission().textContent).toBe(source === 'menu' ? '自动审批' : '工作区内修改');
      expect(!!notice()).toBe(source === 'menu');
      expect(f.input()).toBe(input);
      expect(f.calls.some((call) => call.method === 'permission.mode')).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('startup preparation selects the default first space after directory loading and leaves an empty directory unselected', async () => {
    for (const workspaceIds of [['empty', 'w'], []] as const) {
      const f = fixture(false, true, 'accept_edits', {
        withoutSelection: true,
        workspaceIds,
        holdDirectory: true,
      });
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        expect(f.input()).toBeNull();
        expect(f.calls.some((call) => call.method === 'conversation.branch')).toBe(false);
        await f.releaseDirectory();
        expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe(
          workspaceIds.length ? 'Ordinary directory' : '选择项目',
        );
        await act(async () => {
          const project = f.host.querySelector<HTMLButtonElement>('[aria-label="项目"]')!;
          project.focus();
          project.click();
        });
        const menu = f.host.querySelector('[role="dialog"][aria-label="项目"]')!;
        expect(menu).not.toBeNull();
        const search = menu.querySelector<HTMLInputElement>('input[aria-label="搜索项目"]')!;
        expect(f.host.activeElement).toBe(search);
        const projects = () => [...menu.querySelectorAll('button[aria-pressed]')];
        expect(projects()).toHaveLength(workspaceIds.length);
        expect(menu.querySelector('button:not([aria-pressed])')?.textContent).toBe('添加项目…');
        await act(async () => {
          const setValue = Object.getOwnPropertyDescriptor(
            f.dom.window.HTMLInputElement.prototype,
            'value',
          )!.set!;
          setValue.call(search, '  WORK  ');
          search.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
        });
        expect(projects().map((row) => row.textContent)).toEqual(
          workspaceIds.length ? ['Workspace'] : [],
        );
        expect(menu.querySelector('[role="status"]')?.textContent).toBe(
          workspaceIds.length ? undefined : '没有匹配的项目',
        );
        await act(async () => {
          search.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
          );
        });
        expect(f.host.querySelector('[role="dialog"][aria-label="项目"]')).toBeNull();
        await f.until(() => f.host.activeElement?.getAttribute('aria-label') === '项目');
        await f.click('项目');
        const reopened = f.host.querySelector('[role="dialog"][aria-label="项目"]')!;
        expect(reopened.querySelector<HTMLInputElement>('input')?.value).toBe('');
        expect(reopened.querySelectorAll('button[aria-pressed]')).toHaveLength(workspaceIds.length);
        expect(reopened.querySelector('[aria-pressed="true"]')?.textContent).toBe(
          workspaceIds.length ? 'Ordinary directory' : undefined,
        );
        await act(async () => {
          reopened.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
          );
        });
        await f.edit('new preparation draft');
        expect(promptValue(f.input())).toBe('new preparation draft');
        expect(
          f.calls
            .filter((call) => call.method === 'conversation.branch')
            .map((call) => call.workspaceId),
        ).toEqual(workspaceIds.length ? ['empty'] : []);
        if (!workspaceIds.length)
          expect(
            f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled,
          ).toBe(true);
        expect(
          f.calls.filter((call) =>
            ['createSession', 'conversation.send', 'submit'].includes(call.method),
          ),
        ).toHaveLength(0);
      } finally {
        await f.releaseDirectory();
        await f.close();
      }
    }
  });

  test('new conversation can select a global skill before choosing a project', async () => {
    const f = fixture(false, true, 'accept_edits', { withoutSelection: true, workspaceIds: [] });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const pending = Promise.withResolvers<void>();
    let fail = true;
    bridge.request = async (input) => {
      if (input.method === 'workspace.pick') {
        f.setWorkspaceOrder(['empty']);
        return { kind: 'workspace.picked', workspaceId: 'empty' };
      }
      if (input.method !== 'input.references.search') return request(input);
      f.calls.push(input);
      if (fail) {
        await pending.promise;
        throw Error('catalogue unavailable');
      }
      return {
        kind: 'input.references.search',
        entries: [
          { kind: 'skill', id: 'office.xlsx', name: 'xlsx', source: 'builtin' },
          { kind: 'skill', id: 'user-review', name: 'review', source: 'user' },
          ...(!input.workspaceId
            ? [{ kind: 'plugin' as const, id: 'plugin-global', name: 'Notion' }]
            : []),
          ...(input.workspaceId
            ? [
                {
                  kind: 'skill' as const,
                  id: 'project-review',
                  name: 'project-review',
                  source: 'workspace' as const,
                },
                {
                  kind: 'file' as const,
                  id: 'README.md',
                  name: 'README.md',
                  detail: 'README.md',
                  uri: 'file:///ordinary/README.md',
                },
              ]
            : []),
        ],
      };
    };
    const options = () => [
      ...f.host.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]'),
    ];
    const typeReference = async (value: string) => {
      await act(async () => f.input()!.focus());
      await f.edit(value);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await typeReference('@');
      await f.until(() => f.calls.some((call) => call.method === 'input.references.search'));
      expect(f.host.querySelector('[role="listbox"][aria-busy="true"]')).not.toBeNull();
      expect(options()).toHaveLength(0);
      await act(async () => pending.resolve());
      await f.until(() => Boolean(f.host.querySelector('.prompt-reference-empty')));
      expect(promptValue(f.input())).toBe('@');
      expect(f.dom.window.document.activeElement).toBe(f.input());

      fail = false;
      await typeReference('');
      await typeReference('@');
      await f.until(() => options().length === 3);
      expect(options().map((option) => option.textContent)).toEqual([
        'xlsx内置',
        'review用户',
        'Notion',
      ]);
      await act(async () => options()[1]!.click());
      expect(f.host.querySelector('.prompt-editor-ink [data-prompt-mention]')?.textContent).toBe(
        '@review',
      );
      expect(f.host.querySelector('[role="listbox"]')).toBeNull();
      expect(f.dom.window.document.activeElement).toBe(f.input());
      expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
        true,
      );
      expect(f.calls.filter((call) => call.method === 'input.references.search')).toEqual([
        {
          method: 'input.references.search',
          generation: 1,
          expectedStoreId: 'store',
          sessionId: 'new-conversation',
          query: '',
        },
        {
          method: 'input.references.search',
          generation: 1,
          expectedStoreId: 'store',
          sessionId: 'new-conversation',
          query: '',
        },
      ]);
      await act(async () => {
        const project = f.host.querySelector<HTMLButtonElement>('[aria-label="项目"]')!;
        project.focus();
        project.click();
      });
      await f.click('添加项目…');
      await f.until(
        () => f.host.querySelector('[aria-label="项目"]')?.textContent === 'Ordinary directory',
      );
      expect(f.host.querySelector('.prompt-editor-ink [data-prompt-mention]')?.textContent).toBe(
        '@review',
      );
      await typeReference('@review @');
      await f.until(() => options().length === 4);
      expect(
        options()
          .map((option) => option.textContent)
          .sort(),
      ).toEqual(['README.mdOrdinary directory', 'project-review工作区', 'review用户', 'xlsx内置']);
      expect(
        options()
          .find((option) => option.textContent?.startsWith('README.md'))
          ?.querySelector('.prompt-reference-tag')?.textContent,
      ).toBe('Ordinary directory');
      expect(
        f.calls.filter((call) => call.method === 'input.references.search').at(-1),
      ).toMatchObject({
        workspaceId: 'empty',
        sessionId: 'new-conversation',
      });
      expect(f.calls.some((call) => call.method === 'conversation.send')).toBe(false);
    } finally {
      pending.resolve();
      await f.close();
    }
  });

  test('preparation displays its target throughout branch reads and preserves same-project controls on repeated clicks', async () => {
    const f = fixture();
    const project = () => f.host.querySelector<HTMLButtonElement>('[aria-label="项目"]')!;
    const branch = () => f.host.querySelector<HTMLButtonElement>('[aria-label="分支"]');
    const current = () =>
      [...f.host.querySelectorAll('.sidebar [aria-current="page"]')].map((e) => e.textContent);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      f.holdBranch();
      await f.click('新对话');
      expect(project().textContent).toBe('Workspace');
      expect(project().disabled).toBe(false);
      expect(current()).toEqual(['Workspace']);
      await f.releaseBranch();
      await f.edit('stable draft');
      const projectNode = project(),
        branchNode = branch();
      expect(branchNode?.textContent).toBe('main');
      for (let i = 0; i < 2; i++) {
        f.holdBranch();
        await f.click('新对话');
        expect(project()).toBe(projectNode);
        expect(branch()).toBe(branchNode);
        expect(project().textContent).toBe('Workspace');
        expect(branch()?.textContent).toBe('main');
        expect(current()).toEqual(['Workspace']);
        expect(project().disabled).toBe(false);
        expect(branch()?.disabled).toBe(true);
        expect(
          f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled,
        ).toBe(true);
        expect(promptValue(f.input())).toBe('stable draft');
        await f.releaseBranch();
        expect(project()).toBe(projectNode);
        expect(branch()).toBe(branchNode);
        expect(current()).toEqual(['Workspace']);
        expect(project().disabled).toBe(false);
      }
      f.holdBranch();
      await f.click('在 Ordinary directory 中新建对话');
      expect(project().textContent).toBe('Ordinary directory');
      expect(current()).toEqual(['Ordinary directory']);
      expect(branch()).toBeNull();
      expect(f.host.querySelector('[aria-label="更多设置"]')).toBeNull();
      await f.releaseBranch();
      expect(current()).toEqual(['Ordinary directory']);
      expect(branch()).toBeNull();
      expect(f.host.querySelector('[aria-label="更多设置"]')).toBeNull();
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);
    } finally {
      await f.releaseBranch();
      await f.close();
    }
  });

  test('an unborn project hides Git choices and clears the previous worktree without losing the draft', async () => {
    const f = fixture();
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    bridge.request = async (input) => {
      const result = await request(input);
      if (input.method !== 'conversation.branch' || !result || !('repository' in result))
        return result;
      return input.workspaceId === 'w'
        ? {
            ...result,
            hasHead: true,
            current: undefined,
            branches: [],
            label: '分离 HEAD',
            worktreeAvailable: true,
          }
        : {
            ...result,
            repository: true,
            hasHead: false,
            current: 'main',
            branches: [],
            label: '尚无提交',
          };
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('新对话');
      await f.edit('keep this draft');
      expect(f.host.querySelector('button[aria-label="分支"]')?.textContent).toBe('分离 HEAD');
      await f.click('更多设置');
      await act(async () => {
        const toggle = f.host.querySelector<HTMLButtonElement>(
          '[role="switch"][aria-label="新建工作树"]',
        )!;
        toggle.click();
        toggle.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
      });
      expect(f.host.querySelector('.new-conversation-worktree-summary')).not.toBeNull();
      await f.click('项目');
      await act(async () => {
        const option = [
          ...f.host.querySelectorAll<HTMLButtonElement>('.project-search-option'),
        ].find((item) => item.textContent === 'Ordinary directory');
        expect(option).toBeDefined();
        option!.click();
      });
      expect(f.host.querySelector('button[aria-label="项目"]')?.textContent).toBe(
        'Ordinary directory',
      );
      expect(f.host.querySelector('.new-conversation-worktree-summary')).toBeNull();
      expect(f.host.querySelector('[aria-label="分支"]')).toBeNull();
      expect(f.host.querySelector('[aria-label="更多设置"]')).toBeNull();
      expect(promptValue(f.input())).toBe('keep this draft');
      await f.chooseModel();
      await f.click('发送首条消息');
      const sends = f.calls.filter((call) => call.method === 'conversation.send');
      expect(sends).toHaveLength(1);
      expect(sends[0]?.creation.workspaceId).toBe('empty');
      expect(sends[0]?.worktree).toBeUndefined();
      expect(sends[0]?.targetBranch).toBeUndefined();
      await f.resolve('accepted');
    } finally {
      await f.close();
    }
  });

  test('initial optional project discovery stays silent even in the diagnostic fixture', async () => {
    const f = fixture(false, true, 'auto', { withoutSelection: true });
    try {
      f.rejectBranch();
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      expect(f.calls.some((call) => call.method === 'conversation.branch')).toBe(true);
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
      expect(promptValue(f.input())).toBe('');
    } finally {
      await f.close();
    }
  });

  test('branch selection checks changes before accepting a target and allows retry', async () => {
    const f = fixture();
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let cancelled = true;
    bridge.request = async (input) => {
      if (input.method !== 'conversation.switchBranch') return request(input);
      expect(input.target).toBe('dev');
      const result = await request({
        method: 'conversation.branch',
        generation: input.generation,
        workspaceId: input.workspaceId,
      });
      return !cancelled && result && 'repository' in result
        ? { ...result, current: 'dev', label: 'dev' }
        : result;
    };
    const branch = () => f.host.querySelector<HTMLButtonElement>('[aria-label="分支"]')!;
    const select = async (name: string) => {
      await act(async () => {
        branch().focus();
        branch().dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await f.click(name);
    };
    const toast = () => f.dom.window.document.querySelector('.native-toast')?.textContent;
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('新对话');
      await f.edit('unsent draft');
      await f.chooseModel();
      await select('dev');
      expect(branch().textContent).toBe('main');
      expect(toast()).toBeUndefined();
      expect(promptValue(f.input())).toBe('unsent draft');
      f.rejectBranch();
      await select('dev');
      expect(toast()).toContain('无法确认分支切换结果');
      expect(branch().textContent).toBe('main');
      cancelled = false;
      f.holdBranch();
      await select('dev');
      expect(branch().disabled).toBe(true);
      expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
        true,
      );
      await f.releaseBranch();
      expect(branch().textContent).toBe('dev');
      expect(toast()).toBeUndefined();
      expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
        false,
      );
      expect(f.calls.some((call) => call.method === 'conversation.send')).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('optional branch read failures stay silent and leave the selected project ready to send', async () => {
    const f = fixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('新对话');
      await f.edit('unsent draft');
      await f.chooseModel();
      f.rejectBranch();
      await f.click('新对话');
      await f.chooseModel();
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
      expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe('Workspace');
      expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
        false,
      );
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);
      expect(promptValue(f.input())).toBe('unsent draft');
      await f.click('新对话');
      await f.chooseModel();
      expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
        false,
      );
      expect(f.host.querySelector('[aria-label="分支"]')?.textContent).toBe('main');
      await act(async () => {
        const branch = f.host.querySelector<HTMLButtonElement>('[aria-label="分支"]')!;
        branch.focus();
        branch.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      f.rejectBranch();
      await f.click('刷新分支');
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
      await act(async () => {
        const project = f.host.querySelector<HTMLButtonElement>('[aria-label="项目"]')!;
        project.focus();
        project.click();
      });
      f.rejectBranch();
      await act(async () => {
        const option = [
          ...f.host.querySelectorAll<HTMLElement>('[role="dialog"][aria-label="项目"] button'),
        ].find((item) => item.textContent === 'Ordinary directory');
        expect(option).toBeDefined();
        option!.click();
      });
      expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe('Ordinary directory');
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
      expect(promptValue(f.input())).toBe('unsent draft');
      await f.click('发送首条消息');
      const sends = f.calls.filter((call) => call.method === 'conversation.send');
      expect(sends).toHaveLength(1);
      expect(sends[0]?.creation.workspaceId).toBe('empty');
      expect(sends[0]?.intent.content).toBe('unsent draft');
      expect(sends[0]?.targetBranch).toBeUndefined();
      await f.resolve('accepted');
    } finally {
      await f.close();
    }
  });

  test('adding a project keeps branch discovery silent and an ordinary directory can send without a branch', async () => {
    const f = fixture();
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    bridge.request = async (input) => {
      if (input.method !== 'workspace.pick') return request(input);
      f.calls.push(input);
      return { kind: 'workspace.picked', workspaceId: 'empty' };
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('新对话');
      await f.edit('work in an ordinary folder');
      f.rejectBranch();
      await f.click('添加项目');
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
      expect(f.host.querySelector('[aria-label="项目"]')?.textContent).toBe('Ordinary directory');
      expect(f.host.querySelector('[aria-label="分支"]')).toBeNull();
      expect(promptValue(f.input())).toBe('work in an ordinary folder');
      await f.click('在 Ordinary directory 中新建对话');
      await f.chooseModel();
      expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
        false,
      );
      await f.click('发送首条消息');
      const sends = f.calls.filter((input) => input.method === 'conversation.send');
      expect(sends).toHaveLength(1);
      expect(sends[0]?.creation.workspaceId).toBe('empty');
      expect(sends[0]?.intent.content).toBe('work in an ordinary folder');
      expect(sends[0]?.targetBranch).toBeUndefined();
      await f.resolve('accepted');
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    } finally {
      await f.close();
    }
  });

  test('a successful workspace registration is not relabelled by its subsequent directory read failure', async () => {
    const f = fixture(false, true, 'auto', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let failDirectory = false;
    let failedReads = 0;
    bridge.request = async (input) => {
      if (input.method === 'workspace.pick') {
        f.calls.push(input);
        failDirectory = true;
        return { kind: 'workspace.picked', workspaceId: 'empty' };
      }
      if (input.method === 'directory' && failDirectory) {
        f.calls.push(input);
        failDirectory = false;
        failedReads++;
        throw Error('network_outcome_unknown');
      }
      return request(input);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('keep the unsent draft');
      await f.click('添加项目');
      expect(failedReads).toBe(1);
      expect(f.calls.filter((call) => call.method === 'workspace.pick')).toHaveLength(1);
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
      expect(f.host.body.textContent).not.toContain('添加项目遇到问题');
      expect(f.host.body.textContent).not.toContain('结果待确认');
      expect(promptValue(f.input())).toBe('keep the unsent draft');
      await f.until(() => f.calls.filter((call) => call.method === 'directory').length >= 3);
      expect(f.calls.filter((call) => call.method === 'workspace.pick')).toHaveLength(1);
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
      expect(promptValue(f.input())).toBe('keep the unsent draft');
    } finally {
      await f.close();
    }
  });

  test('a pending branch read cannot replace the later project or delay its first send', async () => {
    const f = fixture();
    const project = () => f.host.querySelector('[aria-label="项目"]')?.textContent;
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Ordinary directory 中新建对话');
      await f.edit('the original draft');
      f.holdBranch();
      await f.click('新对话');
      expect(project()).toBe('Workspace');
      expect(f.host.querySelector('.sidebar [aria-current="page"]')?.textContent).toBe('Workspace');
      expect(f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled).toBe(
        true,
      );
      await f.click('在 Ordinary directory 中新建对话');
      expect(project()).toBe('Ordinary directory');
      await f.releaseBranch();
      expect(project()).toBe('Ordinary directory');
      expect(promptValue(f.input())).toBe('the original draft');
      f.holdBranch();
      await f.click('新对话');
      expect(project()).toBe('Workspace');
      await f.chooseModel();
      await f.click('发送首条消息');
      const send = f.calls.find((call) => call.method === 'conversation.send');
      expect(send?.creation.workspaceId).toBe('w');
      expect(send?.intent.content).toBe('the original draft');
      expect(send?.targetBranch).toBeUndefined();
      await f.resolve('accepted');
      await f.releaseBranch();
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.releaseBranch();
      await f.close();
    }
  });

  test('original global/project preparation and page navigation retain independent drafts without suggestion cards or empty creation', async () => {
    const f = fixture();
    const confirmations: {
      request: import('../../../src/native-bridge').NativeFullPermissionConfirmationRequest;
      resolve(value: boolean): void;
    }[] = [];
    Object.assign(f.dom.window.kiteNative!, {
      confirmFullPermission(
        request: import('../../../src/native-bridge').NativeFullPermissionConfirmationRequest,
      ) {
        return new Promise<boolean>((resolve) => confirmations.push({ request, resolve }));
      },
      cancelFullPermissionConfirmation() {},
    });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('unsaved A\n雪🙂', '当前会话私有草稿');
      await f.click('新对话');
      expect(f.host.querySelector('.new-conversation-welcome')).not.toBeNull();
      await f.edit('prepare draft');
      expect(f.host.querySelector('.new-conversation-welcome h1')?.textContent).toBe(
        '今天想在这个项目中完成什么？',
      );
      expect(f.host.querySelector('.new-conversation-welcome button')).toBeNull();
      expect(f.host.querySelector('.task-suggestions')).toBeNull();
      expect(promptValue(f.input())).toBe('prepare draft');
      await f.click('新对话');
      expect(promptValue(f.input())).toBe('prepare draft');
      await f.click('在 Workspace 中新建对话');
      expect(f.host.querySelector('[aria-label="分支"]')?.textContent).toContain('main');
      // Every explicit preparation entry rechecks the current global recommendation.
      expect(f.calls.filter((call) => call.method === 'conversation.models.read')).toHaveLength(3);
      await f.click('在 Ordinary directory 中新建对话');
      expect(f.host.querySelector('[aria-label="分支"]')).toBeNull();
      expect(f.calls.filter((call) => call.method === 'conversation.models.read')).toHaveLength(4);
      await f.click('定时任务');
      await f.click('新对话');
      expect(promptValue(f.input())).toBe('prepare draft');
      await f.click('Original A');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('unsaved A\n雪🙂');
      await f.click('Other B');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      await f.click('Original A');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('unsaved A\n雪🙂');
      await f.click('新对话');
      expect(promptValue(f.input())).toBe('prepare draft');
      const permission = () =>
        f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
      const chooseFull = async () => {
        await act(async () => {
          permission().focus();
          permission().dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
          );
        });
        await act(async () => {
          const full = [...f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
            (item) => item.textContent?.includes('完全访问'),
          )!;
          expect(full).toBeDefined();
          full.click();
        });
      };
      await chooseFull();
      expect(confirmations).toHaveLength(1);
      expect(confirmations[0]!.request.language).toBe('zh');
      expect(f.host.querySelector('.full-permission-dialog')).toBeNull();
      await act(async () => confirmations[0]!.resolve(false));
      expect(permission().getAttribute('aria-label')).toBe('权限：自动审批');
      await chooseFull();
      expect(confirmations).toHaveLength(2);
      await act(async () => confirmations[1]!.resolve(true));
      expect(permission().getAttribute('aria-label')).toBe('权限：完全访问');
      expect(
        f.calls.filter((call) =>
          ['createSession', 'conversation.send', 'submit'].includes(call.method),
        ),
      ).toHaveLength(0);
      await f.chooseModel();
      await f.click('发送首条消息');
      const firstSend = f.calls.find((call) => call.method === 'conversation.send');
      expect(firstSend).toMatchObject({
        permissionMode: 'full',
        intent: { content: 'prepare draft' },
      });
      await f.resolve('accepted');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('first send clears and renders original text; late failure cannot steal another page, and retry keeps its created Session', async () => {
    const f = fixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.click('在 Workspace 中新建对话');
      await f.edit('first raw\n雪🙂\n\n');
      await f.chooseModel();
      expect(await readNativeRecommendedModel('store')).toBeUndefined();
      await act(async () => {
        const send = f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')!;
        expect(send).not.toBeNull();
        send.click();
        send.click();
      });
      expect(promptValue(f.input())).toBe('');
      expect(f.host.querySelector('.delivery-status')).toBeNull();
      expect(f.host.body.textContent).toContain('first raw');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.host.querySelector('.composer-action')!.getAttribute('aria-busy')).toBe('true');
      const sentModel = { modelId: 'model', reasoningEffort: 'medium' } as const;
      expect(await readNativeRecommendedModel('store')).toEqual(sentModel);
      await f.click('Other B');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      const send = await f.resolve('failed');
      expect(await readNativeRecommendedModel('store')).toEqual(sentModel);
      expect(f.selected()).toBe('b');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
      await act(async () => {
        const item = [...f.host.querySelectorAll<HTMLButtonElement>('.session-row')].find((item) =>
          item.textContent?.includes('新对话'),
        )!;
        item.click();
        await nextDesktopPresentation(f.dom);
      });
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('first raw\n雪🙂\n\n');
      expect(f.calls.filter((call) => call.method === 'createSession')).toHaveLength(0);
      expect(send.creation.workspaceId).toBe('w');
      expect(send.creation.title).toBe('');
      expect(send.intent.modelId).toBe('model');
      expect(send.intent.content).toBe('first raw\n雪🙂');
      expect(send.draftLineEndings).toBe('\n\n');
      await f.click('发送明确的新轮次');
      expect(f.host.querySelector('.composer-action')!.getAttribute('aria-busy')).toBe('true');
      const retry = [...f.calls]
        .reverse()
        .find((call) => call.method === 'conversation.send') as Extract<
        NativeRequest,
        { method: 'conversation.send' }
      >;
      expect(retry.creation).toEqual(send.creation);
      expect(retry.intent.commandId).not.toBe(send.intent.commandId);
      expect(retry.intent.content).toBe(send.intent.content);
      expect(retry.draftLineEndings).toBe(send.draftLineEndings);
      await f.resolve('accepted');
      expect(f.host.querySelector('.composer-action')!.hasAttribute('aria-busy')).toBe(false);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
      expect(f.host.querySelector('.delivery-status')).toBeNull();
      expect(
        [...f.host.querySelectorAll('.message.user')].filter((message) =>
          message.textContent?.includes('first raw'),
        ),
      ).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('a failed first send ends loading and reports through one Toast while the created Session is still loading', async () => {
    const f = fixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('retryable first input');
      await f.chooseModel();
      await f.click('发送首条消息');
      expect(f.host.querySelector('.composer-action')?.getAttribute('aria-busy')).toBe('true');
      expect(f.host.querySelector('.native-toast-card')).toBeNull();
      f.holdSelection();
      const send = await f.resolve('failed', true, 'native_asset_unavailable');
      await f.until(() => !!f.host.querySelector('.native-toast-card'));
      const toast = f.host.querySelector('.native-toast-card');
      expect(toast?.textContent).toContain('本地执行环境尚未就绪');
      expect(f.host.querySelector('.composer-action')?.hasAttribute('aria-busy')).toBe(false);
      expect(f.input('新对话草稿')).toBeDefined();
      expect(f.host.querySelector('.conversation-viewport .delivery-status')).toBeNull();
      expect(f.host.querySelector('.conversation-viewport .turn-failure')).toBeNull();
      expect(f.host.querySelector('.message.user')).toBeNull();
      await f.releaseSelection();
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(f.host.querySelector('.native-toast-card')).toBe(toast);
      expect(f.selected()).toBe(send.creation.sessionId);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('retryable first input');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.releaseSelection();
      await f.close();
    }
  });

  test('an authoritative new session enters the sidebar once and stays if its input is rejected', async () => {
    const f = fixture();
    const published = () =>
      f.host.querySelector<HTMLButtonElement>('.session-row[aria-label="Published conversation"]');
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('first input for an independently published conversation');
      await f.chooseModel();
      const initialCount = f.host.querySelectorAll('.session-row').length;
      await f.click('发送首条消息');
      expect(f.host.querySelectorAll('.session-row')).toHaveLength(initialCount + 1);
      const temporary = f.host.querySelector('.session-row[aria-current="page"]:disabled');
      const send = await f.publishFirstCreation(true, false, 'Published conversation');
      await f.until(() => !!published());
      const row = published();
      expect(row === temporary).toBe(true);
      expect(row?.disabled).toBe(false);
      expect(f.host.querySelectorAll('.session-row')).toHaveLength(initialCount + 1);
      await f.resolve('failed', true, 'native_asset_unavailable');
      await f.until(() => !!f.host.querySelector('.native-toast-card'));
      expect(published()).toBe(row);
      expect(f.host.querySelectorAll('.session-row')).toHaveLength(initialCount + 1);
      await f.click('Other B');
      await f.click('Published conversation');
      expect(f.selected()).toBe(send.creation.sessionId);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('an observed terminal first-input rejection removes the temporary sidebar row', async () => {
    const f = fixture(false, true, 'accept_edits', { provisionalFirst: true });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      const text = 'first input rejected after acceptance';
      await f.edit(text);
      await f.chooseModel();
      const sidebarRows = f.host.querySelectorAll('.session-row').length;
      await f.click('发送首条消息');
      const row = f.host.querySelector('.session-row[aria-current="page"]:disabled');
      expect(row).not.toBeNull();
      const send = await f.resolve('accepted', true, undefined, false);
      expect(f.host.querySelectorAll('.session-row')).toHaveLength(sidebarRows + 1);
      expect(f.host.querySelector('.session-row[aria-current="page"]') === row).toBe(true);
      await f.observeFirstRejection(send);
      await f.until(() => !!f.host.querySelector('.native-toast-card'));
      expect(f.host.querySelectorAll('.session-row')).toHaveLength(sidebarRows);
      expect(promptValue(f.input('新对话草稿'))).toBe(text);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(0);
      await f.click('Other B');
      expect(f.selected()).toBe('b');
      expect(f.host.querySelectorAll('.session-row')).toHaveLength(sidebarRows);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('exact late refusal does not reappear as stale pending row after opening another composition', async () => {
    const f = fixture(false, true, 'accept_edits', {
      provisionalFirst: true,
      workspaceIds: ['w', 'empty'],
    });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let gate: (() => void) | undefined;
    let contacted = 0;
    bridge.request = (async (input: NativeRequest) => {
      if (input.method !== 'conversation.lookup') return request(input);
      const send = f.calls.find((r) => r.method === 'conversation.send');
      if (send?.method !== 'conversation.send') throw Error('first send missing');
      contacted++;
      await new Promise<void>((resolve) => {
        gate = resolve;
      });
      return {
        kind: 'conversation',
        commandId: input.commandId,
        phase: 'failed',
        stage: 'input',
        creation: {
          input: { ...send.creation, firstInputCommandId: send.intent.commandId },
          phase: 'created',
        },
        code: 'credential_unavailable',
        input: {
          intent: send.intent,
          sessionId: send.creation.sessionId,
          phase: 'rejected',
          error: 'credential_unavailable',
          command: {
            id: send.intent.commandId,
            kind: 'run.start',
            originStoreId: send.intent.expectedStoreId,
            sessionId: send.creation.sessionId,
            status: 'rejected',
            cancelRequestedAt: null,
            receipt: { reason: 'credential_unavailable' },
          },
        },
      };
    }) as NativeBridge['request'];
    const rows = () => [...f.host.querySelectorAll<HTMLButtonElement>('.session-row:disabled')];
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('late credential demo');
      await f.chooseModel();
      await f.click('发送首条消息');
      await f.resolve('accepted', true, undefined, false);
      await f.until(() => !!gate);
      expect(rows()).toHaveLength(1);
      await act(async () => gate?.());
      await f.until(() => !!f.host.querySelector('.native-toast-card'));
      expect(contacted).toBeGreaterThan(0);
      expect(rows()).toHaveLength(0);
      expect(promptValue(f.input('新对话草稿'))).toBe('late credential demo');
      await f.click('在 Workspace 中新建对话');
      await f.refreshFacts();
      expect(rows()).toHaveLength(0);
      expect(f.calls.filter((x) => x.method === 'conversation.send')).toHaveLength(1);
    } finally {
      gate?.();
      await f.close();
    }
  });

  test('a verified pre-journal failure explains that retry keeps the created conversation', async () => {
    const f = fixture(false, true, 'accept_edits', { provisionalFirst: true });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('retry with original identity');
      await f.chooseModel();
      await f.click('发送首条消息');
      await f.publishFirstCreation(true);
      await f.resolve('failed', true, 'fixture_pre_journal_rejection', false, 'main-retry-token');
      await f.until(() =>
        [...f.host.querySelectorAll('.native-toast-card')].some((t) =>
          t.textContent?.includes('会话已创建，但首条消息未发送'),
        ),
      );
      expect(f.calls.filter((c) => c.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('recovering a rejected provisional first send retains its original session and editable draft', async () => {
    const f = fixture(false, true, 'accept_edits', { provisionalFirst: true });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('retryable provisional input');
      await f.chooseModel();
      await f.click('发送首条消息');
      const pending = f.host.querySelector('.session-row[aria-current="page"]:disabled');
      expect(pending).not.toBeNull();
      const original = await f.publishFirstCreation(true);
      expect(f.host.querySelector('.session-row[aria-current="page"]') === pending).toBe(true);
      expect(f.input('新对话草稿')).toBeDefined();
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      await f.resolve('failed', true, 'caller_capacity_exceeded', false, 'main-retry-token');
      await f.until(() => !!f.host.querySelector('.native-toast-card'));
      expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('消息未发送');
      expect(f.host.querySelector('.session-row[aria-current="page"]')).toBeNull();
      expect(f.host.querySelector('.session-header') === null).toBe(true);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(0);
      expect(promptValue(f.input('新对话草稿'))).toBe('retryable provisional input');
      expect(
        f.calls.some(
          (call) => call.method === 'select' && call.sessionId === original.creation.sessionId,
        ),
      ).toBe(false);
      await f.edit('edited provisional input');
      await f.click('发送首条消息');
      const retry = await f.resolve('accepted');
      await f.until(() => f.selected() === retry.creation.sessionId);
      expect(retry.creation.sessionId).toBe(original.creation.sessionId);
      expect(retry.intent.commandId).toBe(original.intent.commandId);
      expect(retry.intent.content).toBe('edited provisional input');
      expect(retry.firstInputRetryToken).toBe('main-retry-token');
      expect(f.host.querySelectorAll('.session-row[aria-label="新对话"]')).toHaveLength(1);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test.each([
    'new page',
    'different project',
  ] as const)('opening a %s does not reuse the failed first send proof', async (destination) => {
    const f = fixture(false, true, 'accept_edits', {
      provisionalFirst: true,
      workspaceIds: ['w', 'empty'],
    });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('original provisional input');
      await f.chooseModel();
      await f.click('发送首条消息');
      const original = await f.resolve(
        'failed',
        true,
        'permission_revision_conflict',
        false,
        'main-retry-token',
      );
      if (destination === 'different project') {
        await f.click('项目');
        await act(async () => {
          const menu = f.host.querySelector('[role="dialog"][aria-label="项目"]')!;
          const target = [...menu.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
            (option) => option.textContent === 'Ordinary directory',
          );
          expect(target).toBeDefined();
          target!.click();
        });
        await f.until(
          () => f.host.querySelector('[aria-label="项目"]')?.textContent === 'Ordinary directory',
        );
      } else {
        await f.click('在 Workspace 中新建对话');
      }
      await f.chooseModel();
      await f.edit('different conversation');
      await f.until(
        () =>
          f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled ===
          false,
      );
      await f.click('发送首条消息');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
      const next = await f.resolve('accepted');
      expect(next.creation.sessionId).not.toBe(original.creation.sessionId);
      expect(next.intent.commandId).not.toBe(original.intent.commandId);
      expect(next.firstInputRetryToken).toBeUndefined();
      expect(next.creation.workspaceId).toBe(destination === 'different project' ? 'empty' : 'w');
    } finally {
      await f.close();
    }
  });

  test('a failed provisional send without Main retry proof cannot start a duplicate from the same page', async () => {
    const f = fixture(false, true, 'accept_edits', { provisionalFirst: true });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('draft to keep');
      await f.chooseModel();
      await f.click('发送首条消息');
      await f.resolve('failed', true, 'caller_capacity_exceeded');
      await f.click('发送首条消息');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(promptValue(f.input('新对话草稿'))).toBe('draft to keep');
      await f.until(() =>
        [...f.host.querySelectorAll('.native-toast-card')].some((toast) =>
          toast.textContent?.includes('新对话'),
        ),
      );
    } finally {
      await f.close();
    }
  });

  test('returning from scheduled tasks keeps an accepted first input in preparation until it applies', async () => {
    const f = fixture(false, true, 'accept_edits', { provisionalFirst: true });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('first input awaiting application');
      await f.chooseModel();
      await f.click('发送首条消息');
      const first = await f.resolve('accepted', true, undefined, false);
      await f.click('定时任务');
      await f.click('新对话');
      expect(f.input('新对话草稿')).toBeDefined();
      expect(f.host.querySelectorAll('.session-row[aria-current="page"]:disabled')).toHaveLength(1);
      expect(
        f.calls.some(
          (call) => call.method === 'select' && call.sessionId === first.creation.sessionId,
        ),
      ).toBe(false);
      await f.edit('later draft');
      expect(
        f.host.querySelector<HTMLButtonElement>('button[aria-label="发送首条消息"]')?.disabled,
      ).toBe(true);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('a completed first send preserves the scheduled page and returning enters its original Session directly', async () => {
    const f = fixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('late accepted original');
      await f.chooseModel();
      await f.click('发送首条消息');
      await f.click('定时任务');
      const send = await f.resolve('accepted');
      expect(f.selected()).toBe('a');
      expect(f.host.querySelector('.scheduled-page')).not.toBeNull();
      await f.click('新对话');
      expect(f.host.body.textContent).not.toContain('正在发送');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.selected()).toBe(send.creation.sessionId);
      expect(f.host.body.textContent).not.toContain('已提交');
      expect(f.host.body.textContent).not.toContain('打开本次会话');
      expect(f.host.querySelector('.new-conversation-welcome')).toBeNull();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
      expect(f.host.querySelectorAll('.delivery-status')).toHaveLength(0);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  for (const body of [
    '## original first message 雪🙂\n\n**说明：**保留格式\n\n```ts\nconst original = true;\n```',
    '',
  ]) {
    test(`first submission keeps one readable pending message through delayed selection and history, then hands off without a loading or welcome flash (${body ? 'text and file' : 'file only'})`, async () => {
      const f = fixture(true);
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('Original A');
        await f.click('在 Workspace 中新建对话');
        expect(f.host.querySelector('.new-conversation-welcome')).not.toBeNull();
        (f.dom.window.kiteNative! as NativeBridge).fileReferences = () => [
          { name: '设计说明.pdf', uri: 'file:///synthetic/design.pdf' },
        ];
        await act(async () =>
          f.host.querySelector('[aria-label="添加附件"]')!.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', {
              key: 'Enter',
              bubbles: true,
              cancelable: true,
            }),
          ),
        );
        await act(async () =>
          f.host.querySelector<HTMLElement>('[aria-label="添加文件"]')!.click(),
        );
        const picker = f.host.querySelector<HTMLInputElement>('input[aria-label="选择文件"]')!;
        Object.defineProperty(picker, 'files', {
          value: [
            new f.dom.window.File(['synthetic'], '设计说明.pdf', { type: 'application/pdf' }),
          ],
        });
        await act(async () =>
          picker.dispatchEvent(new f.dom.window.Event('change', { bubbles: true })),
        );
        // File selection now copies independent bytes asynchronously before it becomes sendable.
        for (let attempt = 0; attempt < 100; attempt++) {
          if (f.host.querySelector('.composer-attachment-name')?.textContent === '设计说明.pdf')
            break;
          await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
        }
        expect(f.host.querySelector('.composer-attachment-name')?.textContent).toBe('设计说明.pdf');
        await act(async () => {
          const { setEditorMarkdown } = await import(
            '../../../../../packages/ui/test/prompt-editor.fixture'
          );
          setEditorMarkdown(f.input()!, body);
        });
        await f.chooseModel();
        expect(f.input()!.querySelector('h2')).toBeNull();
        expect(promptValue(f.input())).toBe(body);
        await f.click('发送首条消息');
        const viewport = f.host.querySelector('.conversation-viewport'),
          pending = f.host.querySelector('.message.user');
        expect(pending?.textContent).toContain(body ? 'original first message 雪🙂' : '');
        const markdown = pending?.querySelector('.prompt-markdown');
        const originalMarkdown = markdown && markdownMarkup(markdown);
        if (body) {
          expect(markdown?.querySelector('h2')?.textContent).toBe('original first message 雪🙂');
          expect(markdown?.querySelector('strong')?.textContent).toBe('说明：');
          expect(markdown?.querySelector('.markdown-code-block code')?.textContent?.trimEnd()).toBe(
            'const original = true;',
          );
        }
        expect(
          pending?.querySelector('.message-attachments .composer-attachment-name')?.textContent,
        ).toBe('设计说明.pdf');
        expect(pending?.querySelector('.user-message-body .message-attachments')).toBeNull();
        expect(f.host.querySelector('.delivery-status')).toBeNull();
        f.holdSelection();
        f.holdHistory();
        await f.resolve('accepted');
        const expectPending = () => {
          expect(f.host.querySelector('.conversation-viewport') === viewport).toBe(true);
          expect(f.host.querySelector('.message.user') === pending).toBe(true);
          expect(pending!.isConnected).toBe(true);
          expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
          expect(pending!.querySelectorAll('.composer-attachment')).toHaveLength(1);
          expect(f.host.querySelector('.new-conversation-welcome')).toBeNull();
          expect(f.host.querySelector('.conversation-loading')).toBeNull();
          expect(f.host.querySelector('.welcome')).toBeNull();
          expect(f.host.querySelector('.delivery-status')).toBeNull();
          expect(f.host.body.textContent).not.toContain('打开本次会话');
        };
        expectPending();
        await f.releaseSelection();
        expectPending();
        await f.releaseHistory();
        expect(f.host.querySelector('.conversation-viewport') === viewport).toBe(true);
        expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
        expect(f.host.querySelector('.message.user')!.textContent).toContain(
          body ? 'original first message 雪🙂' : '',
        );
        expect(f.host.querySelector('.message.user') === pending).toBe(true);
        expect(f.host.querySelector('.prompt-markdown') === (markdown ?? null)).toBe(true);
        expect(markdown && markdownMarkup(markdown)).toBe(originalMarkdown);
        expect(f.host.querySelector('.delivery-status')).toBeNull();
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
        expect(
          f.host.querySelectorAll('.message.user .message-attachments .composer-attachment'),
        ).toHaveLength(1);
        expect(f.host.querySelector('.message.user .user-message-body')?.textContent).toContain(
          body ? 'original first message 雪🙂' : '',
        );
        if (!body)
          expect(f.host.querySelector('.message.user .user-message-body')?.childElementCount).toBe(
            0,
          );
      } finally {
        await f.close();
      }
    });
  }

  test('the first reply starts timing with its Run and keeps its place through dispatch and streaming', async () => {
    const executions: Execution[] = [];
    const f = fixture(true, true, 'accept_edits', { deferFirstRun: true, executions });
    const statuses = () => [...f.host.querySelectorAll('.agent-turn .response-status')];
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('首条消息');
      await f.chooseModel();
      await f.click('发送首条消息');
      const user = f.host.querySelector('.message.user')!;
      const footer = user.querySelector('.message-meta')!;
      const status = f.host.querySelector('.conversation-turn-notice')!;
      const expectStatus = (label: string) => {
        expect(f.host.querySelector('.conversation-turn-notice')).toBe(status);
        expect(statuses()).toHaveLength(0);
        expect(status.textContent).toBe(label);
        expect([...f.host.querySelectorAll('.message.user')]).toEqual([user]);
        expect(
          user.compareDocumentPosition(status) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
        ).not.toBe(0);
      };
      expectStatus('正在准备回复…');
      expect(footer.textContent).toBe('');
      expect(footer.hasAttribute('data-default-visible')).toBe(false);
      f.holdSelection();
      const sent = await f.resolve('accepted');
      expectStatus('正在准备回复…');
      await f.releaseSelection();
      expectStatus('正在准备回复…');
      expect(footer.textContent).toBe('');

      const createdAt = Date.now() - 3_000;
      const run: Run = {
        id: 'first-run',
        sessionId: sent.creation.sessionId,
        originStoreId: 'store',
        originCommandId: sent.intent.commandId,
        isActive: true,
        status: 'running',
        configuration: chatRunConfiguration(),
        createdAt,
        finishedAt: null,
        reason: null,
      };
      const input: Message = {
        id: 'saved-input',
        sessionId: run.sessionId,
        runId: run.id,
        seq: '1',
        role: 'user',
        status: 'complete',
        originCommandId: run.originCommandId,
        content: sent.intent.content,
        createdAt,
      };
      await f.publishMessages([input], [run]);
      expect(user.querySelector('.message-meta')).toBe(footer);
      expect(footer.querySelector('time')?.dateTime).toBe(new Date(createdAt).toISOString());
      expect(footer.hasAttribute('data-default-visible')).toBe(false);
      const progress = f.host.querySelector('.agent-turn-running');
      const turn = progress?.closest('.agent-turn') ?? null;
      expect(progress?.textContent).toMatch(/^进行中 \d+ 秒$/);
      expect(Number(progress?.textContent?.match(/\d+/)?.[0])).toBeGreaterThanOrEqual(4);
      expect(f.host.querySelector('.conversation-turn-notice')).toBeNull();
      expect([...f.host.querySelectorAll('.message.user')]).toEqual([user]);
      executions.push({
        id: 'first-model',
        kind: 'model',
        originStoreId: run.originStoreId,
        sessionId: run.sessionId,
        runId: run.id,
        definitionId: 'model',
        definitionVersion: '1',
        status: 'dispatching',
        result: null,
        resultRevision: '0',
        cancelRequestedAt: null,
      });
      await f.refreshFacts();
      // Dispatch alone is not evidence of public reasoning content.
      expect(f.host.querySelector('.agent-turn-running')).toBe(progress);
      expect(f.host.querySelector('.conversation-trace-line')).toBeNull();
      expect(f.host.body.textContent).not.toContain('思考中');
      expect(statuses()).toHaveLength(0);
      expect(f.host.querySelector('.message.assistant')).toBeNull();
      const reasoning: Message = {
        id: 'first-reply',
        sessionId: run.sessionId,
        runId: run.id,
        seq: '2',
        role: 'assistant',
        status: 'incomplete',
        content: '',
        firstOutput: 'reasoning',
        sourceIds: ['first-model'],
        outputBody: {
          kind: 'model_output',
          executionId: 'first-model',
          complete: false,
          contentBytes: '0',
          reasoningBytes: '18',
          toolCallCount: 0,
        },
      };
      await f.publishMessages([input, reasoning], [run]);
      const summary = f.host.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
      expect(summary.closest('.agent-turn')).toBe(turn);
      expect(summary.getAttribute('aria-expanded')).toBe('true');
      const thinking = f.host.querySelector('.conversation-trace-line');
      const expandedProgress = f.host.querySelector('.agent-turn-running');
      expect(thinking?.textContent).toBe('思考中');
      expect(expandedProgress?.closest('button') === summary).toBe(true);
      expect(expandedProgress?.textContent).toMatch(/^进行中 \d+ 秒$/);
      expect(statuses()).toHaveLength(0);
      expect(f.host.querySelector('.message.assistant')).toBeNull();
      const reply: Message = {
        ...reasoning,
        content: '首段正文',
        outputBody: { ...reasoning.outputBody!, contentBytes: '12' },
      };
      await f.publishMessages([input, reply], [run]);
      expect(f.host.querySelector('.agent-turn-running') === expandedProgress).toBe(true);
      expect(expandedProgress?.textContent).toMatch(/^进行中 \d+ 秒$/);
      expect(statuses()).toHaveLength(0);
      expect(f.host.querySelector('.message.assistant .message-meta')).toBeNull();
      expect(f.host.querySelector('.conversation-trace-line')).toBe(thinking);
      const visibleReply = f.host.querySelector('.message.assistant .typeset-chat');
      expect(visibleReply?.textContent).toBe('首段正文');
      await act(async () => summary.click());
      expect(summary.getAttribute('aria-expanded')).toBe('false');
      expect(f.host.querySelector('.conversation-trace-line')).toBeNull();
      expect(f.host.querySelector('.message.assistant .typeset-chat')).toBe(visibleReply);
      const terminal: Run = {
        ...run,
        status: 'completed',
        isActive: false,
        finishedAt: createdAt + 9_000,
      };
      // Run completion may arrive before the final saved message change.
      await f.publishMessages([input, reply], [terminal]);
      expect(statuses()).toHaveLength(0);
      expect(f.host.querySelector('.agent-turn-running')).toBeNull();
      expect(f.host.querySelector('.agent-turn-summary')?.textContent).toBe('用时 9 秒');
      expect(f.host.querySelector('.message.assistant .typeset-chat')).toBe(visibleReply);
      expect(f.host.querySelector('button.agent-turn-summary') === summary).toBe(true);
      expect(summary.getAttribute('aria-expanded')).toBe('false');
      await f.publishMessages(
        [
          input,
          { ...reply, status: 'complete', outputBody: { ...reply.outputBody!, complete: true } },
        ],
        [terminal],
      );
      expect(statuses()).toHaveLength(0);
      expect(f.host.querySelector('.agent-turn-final .message-meta .message-time')).not.toBeNull();
      expect(f.host.querySelectorAll('.agent-turn-final .message.assistant')).toHaveLength(1);
      expect(summary.getAttribute('aria-expanded')).toBe('false');
      await act(async () => summary.click());
      expect(summary.getAttribute('aria-expanded')).toBe('true');
      expect(f.host.querySelector('.conversation-trace-line')?.textContent).toBe('已思考');
      expect(f.host.querySelector('.agent-turn-final .message.assistant .typeset-chat')).toBe(
        visibleReply,
      );
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('a saved first-created conversation waits for fresh grouping when its inactive caches are invalidated', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let historyEpoch = 0;
    let coldReturn = false;
    const metadata: { reader: 'runs' | 'tools'; release: () => void }[] = [];
    bridge.request = async (input) => {
      if (input.method === 'toolMessages.runs' || input.method === 'toolMessages.list') {
        f.calls.push(input);
        const scope = {
          generation: input.generation,
          storeId: 'store',
          sessionId: f.selected(),
          workspaceId: 'w',
          viewSelection: input.viewSelection,
          historyEpoch: input.historyEpoch,
        };
        const result =
          input.method === 'toolMessages.runs'
            ? {
                kind: 'toolMessages.runs' as const,
                readId: input.readId,
                scope,
                runs: f
                  .snapshot()
                  .runs.filter((run) => run.sessionId === scope.sessionId)
                  .map((run) => ({
                    id: run.id,
                    originStoreId: 'store',
                    sessionId: run.sessionId,
                    status: 'completed' as const,
                    isActive: false,
                    createdAt: 1000,
                    finishedAt: 2000,
                    reason: null,
                  })),
              }
            : {
                kind: 'toolMessages.page' as const,
                readId: input.readId,
                scope,
                entries: input.messageIds.map((messageId) => ({
                  messageId,
                  executionId: 'created-tool-execution',
                  definitionId: 'task.spawn',
                  definitionVersion: '1',
                  status: 'succeeded' as const,
                  resultRevision: '1',
                })),
              };
        if (!coldReturn) return result;
        return new Promise<NativeResult>((resolve) =>
          metadata.push({
            reader: input.method === 'toolMessages.runs' ? 'runs' : 'tools',
            release: () => resolve(result),
          }),
        );
      }
      const result = await request(input);
      if (
        (input.method === 'attach' || input.method === 'state' || input.method === 'select') &&
        result &&
        'generation' in result
      )
        return {
          ...result,
          historyEpoch,
          ...(result.selection
            ? { selection: { ...result.selection, runs: coldReturn ? [] : result.selection.runs } }
            : {}),
        };
      return result;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('Created first input remains immediate');
      await f.chooseModel();
      await f.click('发送首条消息');
      expect(f.host.querySelector('.message.user')?.textContent).toContain(
        'Created first input remains immediate',
      );
      const send = await f.resolve('accepted');
      const saved = f.snapshot();
      const original = saved.messages[0]!;
      await f.publishMessages(
        [
          original,
          {
            ...original,
            id: 'created-tool',
            seq: '2',
            role: 'tool',
            sourceIds: ['created-tool-execution'],
            content: 'Saved child tool receipt',
          },
          {
            ...original,
            id: 'created-final',
            seq: '3',
            role: 'assistant',
            sourceIds: [],
            content: 'Saved final reply after creation',
          },
        ],
        saved.runs,
      );
      await f.until(() => !!f.host.querySelector('.agent-turn-final'));
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      await f.click('Other B');
      coldReturn = true;
      historyEpoch++;
      await f.refreshFacts();
      expect(f.selected()).toBe('b');
      f.holdHistory();
      await act(async () => {
        const row = f.host.querySelector<HTMLButtonElement>('.session-row[aria-label="新对话"]');
        expect(row).not.toBeNull();
        row!.click();
        await nextDesktopPresentation(f.dom);
      });
      expect(f.selected()).toBe(send.creation.sessionId);
      // A saved first input must never return as an optimistic placeholder while
      // its uncached persisted history is still being read.
      expect(f.host.querySelector('.message') === null).toBe(true);
      expect(f.host.querySelector('.conversation-loading')).not.toBeNull();
      await f.releaseHistory();
      await f.until(
        () =>
          metadata.some((entry) => entry.reader === 'runs') &&
          metadata.some((entry) => entry.reader === 'tools'),
      );
      expect(f.selected()).toBe(send.creation.sessionId);
      expect(f.host.querySelector('.conversation-loading')).not.toBeNull();
      expect(f.host.querySelector('.message') === null).toBe(true);
      expect(f.host.querySelector('.agent-turn')).toBeNull();
      await act(async () =>
        metadata
          .filter((entry) => entry.reader === 'runs')
          .forEach((entry) => {
            entry.release();
          }),
      );
      expect(f.host.querySelector('.message') === null).toBe(true);
      expect(f.host.querySelector('.conversation-loading')).not.toBeNull();
      await act(async () =>
        metadata
          .filter((entry) => entry.reader === 'tools')
          .forEach((entry) => {
            entry.release();
          }),
      );
      await f.until(() => !!f.host.querySelector('.agent-turn-final'));
      expect(f.host.querySelector('.conversation-loading')).toBeNull();
      expect(f.host.querySelector('.agent-turn-final')?.textContent).toContain(
        'Saved final reply after creation',
      );
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(f.calls.filter((input) => input.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.close();
      await f.releaseHistory();
      for (const entry of metadata) entry.release();
    }
  });

  test('a public first input hands its optimistic bubble to saved history without duplication across refresh and cold mount', async () => {
    const text = 'One actual first input 雪🙂';
    const f = fixture(true, true, 'accept_edits');
    let snapshot: ReturnType<typeof f.snapshot> | undefined;
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.click('在 Workspace 中新建对话');
      await f.edit(text);
      await f.chooseModel();
      await f.click('发送首条消息');
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(f.host.querySelector('.message.user')?.textContent).toContain(text);
      const send = await f.resolve('accepted');
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(f.host.querySelector('.message.user')?.textContent).toContain(text);
      expect(f.host.querySelector('.message.user.sending')).toBeNull();

      const saved = f.snapshot();
      expect(saved.messages[0]?.originCommandId).toBe(send.intent.commandId);
      await f.publishMessages(saved.messages, saved.runs);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(f.host.querySelector('.message.user')?.textContent).toContain(text);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      snapshot = f.snapshot();
    } finally {
      await f.close();
    }

    const cold = fixture(true, true, 'accept_edits', {
      messages: snapshot!.messages.map((message) => ({ ...message, sessionId: 'a' })),
      runs: snapshot!.runs.map((run) => ({ ...run, sessionId: 'a' })),
    });
    try {
      await act(async () => cold.root.render(<NativeDesktop />));
      await cold.click('Original A');
      expect(cold.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(cold.host.querySelector('.message.user')?.textContent).toContain(text);
      expect(cold.calls.some((call) => ['conversation.send', 'submit'].includes(call.method))).toBe(
        false,
      );
    } finally {
      await cold.close();
    }
  });
}
