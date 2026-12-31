import { expect, test } from 'bun:test';
import type { Message, Run } from '@kite-ai/client';
import { act } from 'react';
import type { NativeBridge, NativeRequest, NativeState } from '../../../src/native-bridge';
import { readNativeRecommendedModel } from '../../../src/native-model-preference';
import { captureQueuedPromptChange, promptValue } from '../../native-page-dom.fixture';
import {
  chatRunConfiguration,
  fixture,
  joinPromptReferences,
  NativeDesktop,
  savedPromptFixture,
  sendWorktreeExitInput,
  worktreeBusinessMethods,
  worktreeNavigationFixture,
} from './fixture';

export function registerNavigationTests() {
  test('source navigation via its header only returns to the original source and preserves both drafts', async () => {
    const f = worktreeNavigationFixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Other B');
      await f.until(() => !!f.input('当前会话私有草稿'));
      await f.edit('工作树里尚未发送的草稿', '当前会话私有草稿');
      expect(f.host.querySelector('[aria-label="返回来源会话"]')?.getAttribute('title')).toContain(
        'Original A',
      );
      await f.click('返回来源会话');
      await f.until(() => f.selected() === 'a' && !!f.input('当前会话私有草稿'));
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved A');
      await f.until(() => !!f.host.querySelector('[aria-label="工作树导航"]'));
      await f.until(() => !!f.host.querySelector('[aria-label="工作树导航"]'));
      expect(f.host.querySelector('[aria-label="工作树导航"]')?.textContent).toContain(
        '已返回来源会话',
      );
      await f.click('Other B');
      await f.until(() => promptValue(f.input('当前会话私有草稿')) === '工作树里尚未发送的草稿');
      expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('standalone source navigation input navigates without sending the command or deleting, including an unavailable directory', async () => {
    for (const unavailable of [undefined, 'b', 'a']) {
      const f = worktreeNavigationFixture(unavailable);
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('Other B');
        await f.until(() => !!f.input('当前会话私有草稿'));
        await f.edit('返回来源会话', '当前会话私有草稿');
        await sendWorktreeExitInput(f);
        await f.until(() => f.selected() === 'a');
        expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
        expect(f.host.querySelector('[aria-label="工作区目录不可用"]')).toBeNull();
        await f.click('Other B');
        await f.until(() => promptValue(f.input('当前会话私有草稿')) === '返回来源会话');
      } finally {
        await f.close();
      }
    }
  });

  test('source navigation needs no configured model and the header remains available from a missing workspace', async () => {
    for (const inputCommand of [true, false]) {
      const f = worktreeNavigationFixture('b', true);
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('Other B');
        await f.until(() => !!f.input('当前会话私有草稿'));
        expect(f.host.querySelector('[aria-label="工作区目录不可用"]')).toBeNull();
        if (inputCommand) {
          await f.edit('返回来源会话', '当前会话私有草稿');
          await sendWorktreeExitInput(f);
        } else {
          expect(
            f.host.querySelector<HTMLButtonElement>('[aria-label="返回来源会话"]')?.disabled,
          ).toBe(false);
          await f.click('返回来源会话');
        }
        await f.until(() => f.selected() === 'a');
        expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
      } finally {
        await f.close();
      }
    }
  });

  test('source navigation input already at the creation source stays there and unavailable provenance preserves the command draft', async () => {
    const f = worktreeNavigationFixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('返回来源会话', '当前会话私有草稿');
      await sendWorktreeExitInput(f);
      await f.until(() => !!f.host.querySelector('[aria-label="工作树导航"]'));
      expect(f.selected()).toBe('a');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('返回来源会话');
      expect(f.host.querySelector('[aria-label="工作树导航"]')?.textContent).toContain(
        '已是工作树的创建来源会话',
      );
      await f.click('Other B');
      f.setRelation(undefined);
      await f.edit('返回来源项目', '当前会话私有草稿');
      await sendWorktreeExitInput(f);
      await f.until(
        () =>
          !!f.host.querySelector('[aria-label="工作树导航"]')?.textContent?.includes('无法核实'),
      );
      expect(f.selected()).toBe('b');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('返回来源项目');
      expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('source navigation rechecks vanished, cross-Store and mismatched source relationships before selecting', async () => {
    for (const invalid of ['missing', 'foreign-store', 'wrong-workspace'] as const) {
      const f = worktreeNavigationFixture();
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('Other B');
        await f.edit('保留目标会话草稿', '当前会话私有草稿');
        if (invalid === 'missing') f.setSourceVisible(false);
        if (invalid === 'foreign-store') f.setDirectoryStore('another-store');
        if (invalid === 'wrong-workspace')
          f.setRelation({ sessionId: 'a', workspaceId: 'worktree' });
        await f.click('返回来源会话');
        await f.until(
          () =>
            !!f.host.querySelector('[aria-label="工作树导航"]')?.textContent?.includes('无法核实'),
        );
        expect(f.selected()).toBe('b');
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('保留目标会话草稿');
        expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
      } finally {
        await f.close();
      }
    }
  });

  test('late source navigation directory results cannot override a later explicit session selection', async () => {
    const f = worktreeNavigationFixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Other B');
      await f.edit('工作树草稿保留', '当前会话私有草稿');
      f.holdNavigationDirectory();
      await f.click('返回来源会话');
      await f.until(f.directoryHeld);
      await f.click('Third C');
      await f.releaseNavigationDirectory();
      await f.until(() => f.selected() === 'c' && !!f.input('当前会话私有草稿'));
      expect(f.host.querySelector('.breadcrumb strong')?.textContent).toBe('Third C');
      expect(f.host.querySelector('[aria-label="工作树导航"]')).toBeNull();
      await f.click('Other B');
      await f.until(() => promptValue(f.input('当前会话私有草稿')) === '工作树草稿保留');
      expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('a late selection cannot take over the composer after opening a new conversation', async () => {
    const f = fixture(true);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.until(() => !!f.input('当前会话私有草稿'));
      f.holdSelection();
      await f.click('Other B');
      await f.until(() =>
        f.calls.some((call) => call.method === 'select' && call.sessionId === 'b'),
      );
      await f.click('新对话');
      await f.until(() => !!f.input());
      await f.edit('为新会话输入的草稿');
      await f.releaseSelection();
      expect(!!f.input()).toBe(true);
      expect(promptValue(f.input())).toBe('为新会话输入的草稿');
      expect(!!f.input('当前会话私有草稿')).toBe(false);
    } finally {
      await f.releaseSelection();
      await f.close();
    }
  });

  test('the plugin catalogue reads a global account and checks only the selected session without opening a connection', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const app = {
      pluginId: 'notion-id',
      marketplaceEntryId: 'kite-apps:notion',
      source: 'https://github.com/ferqx/kite-code',
      revision: 'a'.repeat(40),
      manifest: { name: 'Notion' },
      skills: [],
      diagnostics: [],
      enabled: true,
      mcp: [
        {
          name: 'notion',
          serverId: 'notion-server',
          transport: 'streamable-http' as const,
          available: true,
          ready: false,
        },
      ],
    };
    bridge.request = async (input) => {
      const result = await request(input);
      if (input.method === 'settings.plugins.list')
        return { kind: 'settings.plugins.list', plugins: [app] };
      if (input.method === 'settings.plugins.account' && input.operation === 'tools')
        return {
          kind: 'settings.plugins.mcp.tools',
          serverId: input.serverId,
          revision: input.revision,
          supportsSkills: false,
          total: 1,
          snapshot: 'd'.repeat(64),
          next: null,
          tools: [{ name: 'read_live_page', description: '当前账号工具', access: 'read' }],
        };
      if (input.method === 'settings.plugins.account')
        return {
          kind: 'settings.plugins.account',
          serverId: input.serverId,
          observationId: 2,
          credentialPresent: true,
          requiresLogin: false,
        };
      if (input.method === 'settings.plugins.mcp.read')
        return {
          kind: 'settings.plugins.mcp',
          observationId: 3,
          serverId: input.serverId,
          canWrite: true,
          admitted: true,
          canConnect: true,
          ready: false,
          loginAllowed: false,
          credentialPresent: true,
          submissions: [],
        };
      return result;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.until(() => !!f.input('当前会话私有草稿'));
      f.holdSelection();
      await f.click('Other B');
      await f.until(() =>
        f.calls.some((call) => call.method === 'select' && call.sessionId === 'b'),
      );
      await f.click('插件');
      await f.until(() => !!f.host.querySelector('.kite-plugin-storefront'));
      expect(f.calls.filter((call) => call.method === 'settings.plugins.list')).toHaveLength(0);
      expect(
        f.host
          .querySelector('.kite-plugin-storefront [role="tabpanel"][data-state=active]')
          ?.getAttribute('aria-busy'),
      ).toBe('true');
      await f.releaseSelection();
      await f.until(() => !!f.host.querySelector('[aria-label="连接 Notion"]'));
      await f.click('连接 Notion');
      await f.until(() => f.calls.some((call) => call.method === 'settings.plugins.mcp.read'));
      await f.until(
        () =>
          !!f.dom.window.document
            .querySelector('.plugin-contents')
            ?.textContent?.includes('read_live_page'),
      );
      const accounts = f.calls.filter((call) => call.method === 'settings.plugins.account');
      expect(accounts).toMatchObject([
        { operation: 'status', pluginId: app.pluginId, revision: app.revision },
        {
          operation: 'tools',
          pluginId: app.pluginId,
          serverId: 'notion-server',
          revision: app.revision,
        },
      ]);
      for (const entry of accounts)
        expect('workspaceId' in entry || 'sessionId' in entry).toBeFalse();
      expect(f.calls.filter((call) => call.method === 'settings.plugins.mcp.read')).toMatchObject([
        { workspaceId: 'w', sessionId: 'b', pluginId: 'notion-id' },
      ]);
      expect(f.dom.window.document.querySelector('[role="dialog"]')).toBeNull();
      expect(f.dom.window.document.querySelector('.plugin-page-editor')?.textContent).toContain(
        '已授权 Notion',
      );
      expect(f.calls.some((call) => call.method === 'settings.plugins.mcp.submit')).toBeFalse();
      expect(f.calls.some((call) => call.method === 'settings.plugins.mcp.lookup')).toBeFalse();
    } finally {
      await f.releaseSelection();
      await f.close();
    }
  });

  test('plugin trial opens a new conversation with the exact plugin reference and waits for Send', async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const registered = {
      pluginId: 'installed-notion',
      installationComplete: true,
      account: 'authorized' as const,
      marketplaceEntryId: 'kite-apps:notion',
      source: 'https://github.com/ferqx/kite-code',
      revision: 'a'.repeat(40),
      manifest: { name: 'Notion' },
      skills: [],
      mcp: [
        {
          name: 'notion',
          transport: 'streamable-http' as const,
          available: true,
          serverId: 'server',
          ready: true,
        },
      ],
      diagnostics: [],
      enabled: true,
    };
    bridge.request = async (input) => {
      const result = await request(input);
      if (input.method === 'settings.plugins.list')
        return { kind: 'settings.plugins.list', plugins: [registered] };
      if (input.method === 'input.references.resolve')
        return {
          kind: 'input.references.resolve',
          unavailableIds: input.ids.filter((id) => id !== `plugin:${registered.pluginId}`),
        };
      return result;
    };
    const draft = '@Notion 查找最近更新的产品需求文档，汇总关键变化。';
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.until(() => !!f.input());
      await f.click('插件');
      await f.until(() => !!f.host.querySelector('[aria-label="试用 Notion"]'));
      expect(
        f.host.querySelector('[data-marketplace-entry="kite-apps:notion"]')?.textContent,
      ).toContain('已连接');
      await f.click('试用 Notion');
      await f.until(
        () => f.host.querySelector('[data-prompt-mention="plugin"]')?.textContent === '@Notion',
      );
      expect(f.host.querySelector('.kite-marketplace')).toBeNull();
      expect(promptValue(f.input())).toBe(draft);
      expect(
        f.calls.some(({ method }) => method === 'submit' || method === 'conversation.send'),
      ).toBeFalse();
      await f.chooseModel();
      await f.until(
        () =>
          f.host.querySelector<HTMLButtonElement>('[aria-label="发送首条消息"]')?.disabled ===
          false,
      );
      await f.click('发送首条消息');
      await f.until(() => f.calls.some(({ method }) => method === 'conversation.send'));
      expect(f.calls.find(({ method }) => method === 'conversation.send')).toMatchObject({
        intent: {
          content: joinPromptReferences(draft, [
            { kind: 'plugin', id: registered.pluginId, name: registered.manifest.name },
          ]),
        },
      });
    } finally {
      await f.close();
    }
  });

  test('a pending source navigation directory read keeps the draft editable and restores the latest edit after returning', async () => {
    const f = worktreeNavigationFixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Other B');
      await f.edit('目录读取前的工作树草稿', '当前会话私有草稿');
      f.holdNavigationDirectory();
      await f.click('返回来源会话');
      await f.until(f.directoryHeld);
      expect(f.input('当前会话私有草稿')?.hasAttribute('readonly')).toBe(false);
      expect(f.host.querySelector<HTMLButtonElement>('[data-model-trigger]')?.disabled).toBe(false);
      expect(
        f.host.querySelector<HTMLButtonElement>('.session-header [aria-label="返回来源会话"]')
          ?.disabled,
      ).toBe(true);
      await f.edit('读取期间继续编辑的最新草稿', '当前会话私有草稿');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('读取期间继续编辑的最新草稿');
      expect(
        f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]')?.disabled,
      ).toBe(true);
      await f.click('发送明确的新轮次');
      expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
      await f.releaseNavigationDirectory();
      await f.until(() => f.selected() === 'a');
      await f.click('Other B');
      await f.until(
        () => promptValue(f.input('当前会话私有草稿')) === '读取期间继续编辑的最新草稿',
      );
      expect(f.calls.filter((call) => worktreeBusinessMethods.has(call.method))).toEqual([]);
    } finally {
      await f.close();
    }
  });

  for (const content of [
    '退出工作树',
    '退出 Git 工作树',
    'exit worktree',
    'leave worktree',
    '请解释退出工作树会发生什么。',
    '```\nexit worktree\n```',
    '"退出工作树"',
    '删除工作树 D:/example/worktree',
  ]) {
    test(`ordinary text remains model input instead of a local worktree exit: ${content}`, async () => {
      const f = worktreeNavigationFixture();
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('Other B');
        await f.until(() => {
          const editor = f.input('当前会话私有草稿');
          const send = f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]');
          return promptValue(editor) === 'saved B' && send?.disabled === false;
        });
        await f.edit(content, '当前会话私有草稿');
        await f.click('发送明确的新轮次');
        await f.until(() => f.calls.some((call) => call.method === 'submit'));
        expect(f.calls.find((call) => call.method === 'submit')).toMatchObject({
          sessionId: 'b',
          intent: {
            kind: 'run.start',
            content: content.startsWith('```') ? expect.stringContaining('exit worktree') : content,
          },
        });
        expect(f.selected()).toBe('b');
      } finally {
        await f.close();
      }
    });
  }

  test('a standalone worktree exit with a file attachment remains ordinary model input', async () => {
    const f = worktreeNavigationFixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Other B');
      (f.dom.window.kiteNative! as NativeBridge).fileReferences = () => [
        { name: 'context.pdf', uri: 'file:///synthetic/context.pdf' },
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
      await act(async () => f.host.querySelector<HTMLElement>('[aria-label="添加文件"]')!.click());
      const picker = f.host.querySelector<HTMLInputElement>('input[aria-label="选择文件"]')!;
      Object.defineProperty(picker, 'files', {
        value: [new f.dom.window.File(['context'], 'context.pdf', { type: 'application/pdf' })],
      });
      await act(async () =>
        picker.dispatchEvent(new f.dom.window.Event('change', { bubbles: true })),
      );
      await f.until(
        () => f.host.querySelector('.composer-attachment-name')?.textContent === 'context.pdf',
      );
      await f.edit('退出工作树', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      await f.until(() => f.calls.some((call) => call.method === 'submit'));
      expect(f.calls.find((call) => call.method === 'submit')).toMatchObject({
        sessionId: 'b',
        intent: {
          kind: 'run.start',
          content: '退出工作树',
        },
        fileIds: [expect.any(String)],
      });
      expect(f.selected()).toBe('b');
      expect(f.host.querySelector('[aria-label="工作树导航"]')).toBeNull();
    } finally {
      await f.close();
    }
  });

  test('saving after accepted saved input uses the consumed draft revision in the same Session', async () => {
    const f = savedPromptFixture();
    try {
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      await f.click('Original A');
      await f.edit('/plan', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      const plan = () => f.host.querySelector('[aria-label="关闭计划模式"]');
      expect(plan()).not.toBeNull();
      await f.edit('saved and submitted A', '当前会话私有草稿');
      await f.click('保留草稿');
      await f.click('发送计划任务');
      expect(f.saved.get('a')?.revision).toBe(3);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
      expect(plan()).not.toBeNull();
      await f.click('关闭计划模式');
      expect(plan()).toBeNull();
      await f.edit('new draft B', '当前会话私有草稿');
      await f.click('保留草稿');
      expect(f.writes().map((input) => input.revision)).toEqual([1, 3]);
      expect(f.saved.get('a')?.content).toBe('new draft B');
      expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
    } finally {
      await f.close();
    }
  });

  test('saved draft reconciliation preserves edits queued during acceptance and during its awaited read', async () => {
    const f = savedPromptFixture({ holdSubmit: true });
    let releaseRead: (() => void) | undefined;
    try {
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      await f.click('Original A');
      const queuedChange = captureQueuedPromptChange(f.input('当前会话私有草稿')!);
      await f.click('发送明确的新轮次');
      await act(async () => queuedChange('B typed before acceptance'));
      await f.releaseSubmit();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('B typed before acceptance');
      f.setReadOverride(
        (value) =>
          new Promise((resolve) => {
            releaseRead = () => resolve(value);
          }),
      );
      const duringRead = captureQueuedPromptChange(f.input('当前会话私有草稿')!);
      await f.click('保留草稿');
      expect(releaseRead).toBeDefined();
      expect(f.writes()).toHaveLength(0);
      await act(async () => duringRead('C typed while checking revision'));
      f.setReadOverride();
      await act(async () => releaseRead?.());
      expect(f.writes().map((input) => [input.revision, input.content])).toEqual([
        [2, 'B typed before acceptance'],
      ]);
      expect(f.saved.get('a')).toMatchObject({ revision: 3, content: 'B typed before acceptance' });
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('C typed while checking revision');
      await f.click('保留草稿');
      expect(f.saved.get('a')).toMatchObject({
        revision: 4,
        content: 'C typed while checking revision',
      });
      expect(f.writes().map((input) => input.revision)).toEqual([2, 3]);
    } finally {
      await f.releaseSubmit();
      await act(async () => releaseRead?.());
      await f.close();
    }
  });

  for (const callerOnly of [false, true])
    test(`an accepted-after-unknown saved draft reconciles without clearing later input (${callerOnly ? 'caller' : 'input then caller'})`, async () => {
      const f = savedPromptFixture({ unknown: true, callerOnly });
      try {
        await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
        await f.click('Original A');
        await f.click('发送明确的新轮次');
        await f.edit('later input after unknown', '当前会话私有草稿');
        await f.confirm();
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('later input after unknown');
        await f.click('保留草稿');
        expect(f.writes().map((input) => input.revision)).toEqual([2]);
        expect(f.saved.get('a')?.content).toBe('later input after unknown');
        const reads = f.calls.filter((input) => input.method === 'draft.read').length;
        await f.refreshFacts();
        await f.refreshFacts();
        await f.edit('another edit', '当前会话私有草稿');
        await f.click('保留草稿');
        expect(f.writes().map((input) => input.revision)).toEqual([2, 3]);
        expect(f.calls.filter((input) => input.method === 'draft.read')).toHaveLength(reads);
        expect(f.calls.filter((input) => input.method === 'submit')).toHaveLength(1);
      } finally {
        await f.close();
      }
    });

  test('ordinary unsaved input is saved before submission and later edits use its consumed CAS baseline', async () => {
    const f = savedPromptFixture();
    try {
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      await f.click('Original A');
      await f.edit('not the saved input', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      const reads = f.calls.filter((input) => input.method === 'draft.read').length;
      await f.edit('next unsent edit', '当前会话私有草稿');
      await f.click('保留草稿');
      expect(f.writes().map((input) => input.revision)).toEqual([1, 3]);
      expect(f.calls.filter((input) => input.method === 'draft.read')).toHaveLength(reads + 1);
      expect(f.saved.get('a')?.content).toBe('next unsent edit');
    } finally {
      await f.close();
    }
  });

  test('a new submission cannot replace the prior draft clear while its conflict read is pending', async () => {
    const f = savedPromptFixture();
    const held = Promise.withResolvers<void>();
    try {
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      await f.click('Original A');
      // The first send has consumed the restored revision in Main. Its receipt
      // has not reached the editor yet when the next draft starts saving.
      f.saved.set('a', {
        ...f.saved.get('a')!,
        revision: 2,
        content: '',
        consumedFrom: { commandId: 'first-command', revision: 1 },
      });
      let reading = false;
      f.setReadOverride(async (value) => {
        reading = true;
        await held.promise;
        return value;
      });
      await f.edit('quick follow-up', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      await f.until(() => reading && f.calls.some((call) => call.method === 'submit'));
      await act(async () => held.resolve());
      await f.edit('unsent after follow-up', '当前会话私有草稿');
      await act(async () => f.flushDrafts());
      expect(f.saved.get('a')).toMatchObject({ revision: 3, content: 'unsent after follow-up' });
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    } finally {
      held.resolve();
      await f.close();
    }
  });

  test('an accepted original proof cannot silently rebase over newer nonempty persisted text', async () => {
    const f = savedPromptFixture({ unknown: true });
    try {
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      await f.click('Original A');
      await f.click('发送明确的新轮次');
      f.saved.set('a', { ...f.saved.get('a')!, revision: 2, content: 'another writer saved this' });
      await f.confirm();
      await f.edit('my later edit', '当前会话私有草稿');
      await f.click('保留草稿');
      expect(f.writes().map((input) => input.revision)).toEqual([1]);
      expect(f.saved.get('a')?.content).toBe('another writer saved this');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('my later edit');
      expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    } finally {
      await f.close();
    }
  });

  test('an independent empty saved draft is not mistaken for committed receipt consumption', async () => {
    const f = savedPromptFixture({ unknown: true });
    try {
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      await f.click('Original A');
      await f.click('发送明确的新轮次');
      f.saved.set('a', { ...f.saved.get('a')!, revision: 2, content: '' });
      await f.confirm();
      await f.edit('my later edit', '当前会话私有草稿');
      await f.click('保留草稿');
      expect(f.writes().map((input) => input.revision)).toEqual([1]);
      expect(f.saved.get('a')?.content).toBe('');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('my later edit');
      expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    } finally {
      await f.close();
    }
  });

  for (const mismatch of [
    { id: 'different-draft' },
    { storeId: 'different-store' },
    { workspaceId: 'different-workspace' },
    { rootSessionId: 'different-session' },
    { revision: 3 },
    { consumedFrom: { commandId: 'different-command', revision: 1 } },
    { consumedFrom: undefined },
  ])
    test(`saved draft reconciliation rejects a nonmatching consumed read ${JSON.stringify(mismatch)}`, async () => {
      const f = savedPromptFixture();
      try {
        await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
        await f.click('Original A');
        await f.click('发送明确的新轮次');
        f.setReadOverride((value) => ({ ...value, ...mismatch }));
        await f.edit('newer editor text', '当前会话私有草稿');
        await f.click('保留草稿');
        expect(f.writes().map((input) => input.revision)).toEqual([1]);
        expect(f.saved.get('a')?.revision).toBe(2);
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('newer editor text');
        expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
        expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
      } finally {
        await f.close();
      }
    });

  test('saved draft reconciliation requires the original consumed-from revision', async () => {
    const f = savedPromptFixture();
    try {
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      await f.click('Original A');
      await f.click('发送明确的新轮次');
      f.setReadOverride((value) => ({
        ...value,
        consumedFrom: { ...value.consumedFrom!, revision: 0 },
      }));
      await f.edit('newer editor text', '当前会话私有草稿');
      await f.click('保留草稿');
      expect(f.writes().map((input) => input.revision)).toEqual([1]);
      expect(f.saved.get('a')?.revision).toBe(2);
      expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    } finally {
      await f.close();
    }
  });

  for (const returnToOriginal of [false, true])
    test(`a late consumed-draft read cannot save into a newer ${returnToOriginal ? 'same-Session view' : 'Session'}`, async () => {
      const f = savedPromptFixture();
      let releaseRead: (() => void) | undefined;
      try {
        await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
        await f.click('Original A');
        await f.click('发送明确的新轮次');
        await f.edit('A stays unsaved', '当前会话私有草稿');
        f.setReadOverride(
          (value) =>
            new Promise((resolve) => {
              releaseRead = () => resolve(value);
            }),
        );
        await f.click('保留草稿');
        expect(releaseRead).toBeDefined();
        f.setReadOverride();
        await f.click('Other B');
        if (returnToOriginal) await f.click('Original A');
        await act(async () => releaseRead?.());
        expect(f.writes().every((input) => input.sessionId === 'a')).toBe(true);
        expect(f.writes()).toHaveLength(1);
        expect(promptValue(f.input('当前会话私有草稿'))).toBe(
          returnToOriginal ? 'A stays unsaved' : 'saved B',
        );
        await f.click('保留草稿');
        expect(f.writes().map((input) => [input.sessionId, input.revision])).toEqual([
          ['a', 2],
          [returnToOriginal ? 'a' : 'b', returnToOriginal ? 3 : 1],
        ]);
        expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
      } finally {
        await act(async () => releaseRead?.());
        await f.close();
      }
    });

  for (const next of ['other', 'return', 'quitting', 'cancelled-quit'] as const)
    test(`a superseded consumed-draft read rejection stays out of the ${next} view`, async () => {
      const f = savedPromptFixture();
      let rejectRead: (() => void) | undefined;
      try {
        await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
        await f.click('Original A');
        await f.click('发送明确的新轮次');
        await f.edit('unsaved A survives the read', '当前会话私有草稿');
        f.setReadOverride(
          () =>
            new Promise((_resolve, reject) => {
              rejectRead = () => reject(Error('draft_storage_unavailable'));
            }),
        );
        await f.click('保留草稿');
        expect(rejectRead).toBeDefined();
        f.setReadOverride();
        if (next === 'other' || next === 'return') {
          await f.click('Other B');
          if (next === 'return') await f.click('Original A');
        } else {
          await f.lifecycle('quitting');
          if (next === 'cancelled-quit') await f.lifecycle('active');
        }
        await act(async () => rejectRead?.());
        expect(f.writes().every((input) => input.sessionId === 'a')).toBe(true);
        expect(f.writes()).toHaveLength(next === 'other' || next === 'return' ? 1 : 0);
        expect(f.host.querySelector('[role="alertdialog"]') === null).toBe(true);
        expect(promptValue(f.input('当前会话私有草稿'))).toBe(
          next === 'other' ? 'saved B' : 'unsaved A survives the read',
        );
      } finally {
        await act(async () => rejectRead?.());
        await f.close();
      }
    });

  test('a diagnostic consumed-draft read rejection stays silent and an explicit retry still reconciles', async () => {
    const f = savedPromptFixture();
    try {
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      await f.click('Original A');
      await f.click('发送明确的新轮次');
      await f.edit('unsaved draft after accepted input', '当前会话私有草稿');
      f.setReadOverride(() => {
        throw Error('draft_storage_unavailable');
      });
      await f.click('保留草稿');
      expect(f.writes()).toHaveLength(0);
      expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('unsaved draft after accepted input');
      f.setReadOverride();
      await f.click('保留草稿');
      expect(f.writes().map((input) => input.revision)).toEqual([2]);
      expect(f.saved.get('a')?.content).toBe('unsaved draft after accepted input');
    } finally {
      await f.close();
    }
  });

  test('a diagnostic draft write rejection preserves the newer view without a toast', async () => {
    const f = savedPromptFixture();
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let rejectWrite: (() => void) | undefined;
    bridge.request = async (input) => {
      if (input.method !== 'draft.write' || rejectWrite) return request(input);
      f.calls.push(input);
      return new Promise((_resolve, reject) => {
        rejectWrite = () => reject(Error('draft_storage_unavailable'));
      });
    };
    try {
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      await f.click('Original A');
      await f.click('发送明确的新轮次');
      await f.edit('original explicit save', '当前会话私有草稿');
      await f.click('保留草稿');
      expect(f.writes().map((input) => input.revision)).toEqual([2]);
      await f.click('Other B');
      await act(async () => rejectWrite?.());
      expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
    } finally {
      await act(async () => rejectWrite?.());
      await f.close();
    }
  });

  test('late saved prompt reads on a cached Session preserve newer input, including an explicitly empty draft', async () => {
    for (const text of ['new prompt 雪🙂', '']) {
      const f = fixture(true);
      const bridge = f.dom.window.kiteNative! as NativeBridge;
      const request = bridge.request;
      let release: (() => void) | undefined;
      let holdRead = false;
      bridge.request = async (input) => {
        const result = await request(input);
        if (holdRead && input.method === 'draft.read' && input.sessionId === 'b')
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        return result;
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('Original A');
        await f.click('Other B');
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
        await f.click('Original A');
        holdRead = true;
        await f.click('Other B');
        expect(release).toBeDefined();
        expect(f.input('当前会话私有草稿')?.hasAttribute('readonly')).toBe(false);
        await f.edit('an intermediate edit', '当前会话私有草稿');
        await f.edit(text, '当前会话私有草稿');
        await act(async () => release?.());
        expect(promptValue(f.input('当前会话私有草稿'))).toBe(text);
        bridge.request = request;
        await f.click('Original A');
        await f.click('Other B');
        expect(promptValue(f.input('当前会话私有草稿'))).toBe(text);
        expect(f.calls.some((call) => call.method === 'submit')).toBe(false);
      } finally {
        await act(async () => release?.());
        await f.close();
      }
    }
  });

  test('an accepted prompt is removed from its own cache after leaving, while unknown and rejected submissions retain it', async () => {
    for (const phase of [
      'accepted',
      'applied',
      'terminal',
      'submitting',
      'unknown',
      'failed',
      'rejected',
    ] as const) {
      const f = fixture(true);
      const bridge = f.dom.window.kiteNative! as NativeBridge;
      const request = bridge.request;
      let release: (() => void) | undefined;
      bridge.request = async (input) => {
        const result = await request(input);
        if (input.method !== 'submit') return result;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return {
          sessionId: input.sessionId,
          intent: {
            kind: input.intent.kind,
            expectedStoreId: input.intent.expectedStoreId,
            commandId: input.intent.commandId,
          },
          phase,
        };
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('Original A');
        await f.edit('original submitted prompt 雪🙂', '当前会话私有草稿');
        await f.click('发送明确的新轮次');
        const sentModel = { modelId: 'model', reasoningEffort: 'medium' } as const;
        expect(await readNativeRecommendedModel('store')).toEqual(sentModel);
        expect(release).toBeDefined();
        await f.click('Other B');
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
        // One successful receipt also arrives after A has already become visible again.
        if (phase === 'applied') await f.click('Original A');
        await act(async () => release?.());
        expect(await readNativeRecommendedModel('store')).toEqual(sentModel);
        if (phase !== 'applied') expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
        else expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
        await f.click('Original A');
        expect(promptValue(f.input('当前会话私有草稿'))).toBe(
          ['accepted', 'applied', 'terminal'].includes(phase)
            ? ''
            : 'original submitted prompt 雪🙂',
        );
        if (phase === 'unknown' || phase === 'failed' || phase === 'rejected') {
          const toast = f.host.querySelector('.native-toast-card');
          expect(toast?.textContent).toContain(
            phase === 'unknown' ? '发送结果尚未确认' : '发送失败',
          );
          expect(toast?.closest('.conversation-viewport')).toBeNull();
          expect(f.host.querySelector('.conversation-viewport .delivery-status')).toBeNull();
          expect(f.host.querySelector('.conversation-viewport .turn-failure')).toBeNull();
          expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
        }
        expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
      } finally {
        await act(async () => release?.());
        await f.close();
      }
    }
  });

  test('ordinary saved input takes over its local user message only with matching Store Session and Run provenance', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined;
    bridge.request = async (input) => {
      const result = await request(input);
      if (input.method !== 'submit') return result;
      submitted = input;
      return {
        sessionId: input.sessionId,
        intent: input.intent,
        phase: 'accepted',
      };
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('ordinary original input 雪🙂\n\n', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      expect(submitted?.intent.kind).toBe('run.start');
      expect(submitted?.intent.content).toBe('ordinary original input 雪🙂');
      const commandId = submitted!.intent.commandId;
      const message: Message = {
        id: 'ordinary-saved-input',
        role: 'user',
        status: 'complete',
        sessionId: 'a',
        runId: 'ordinary-input-run',
        seq: '1',
        // Deliberately different text: takeover must follow identity, never text equality.
        content: 'durable original input 雪🙂',
        sourceIds: [commandId],
      };
      const run = {
        id: message.runId,
        configuration: chatRunConfiguration(),
        sessionId: 'a',
        originStoreId: 'store',
        originCommandId: commandId,
        status: 'completed',
        isActive: false,
        createdAt: 1,
        finishedAt: 2,
        reason: null,
      } as Run;
      // Source IDs on a foreign Session cannot consume A's local projection.
      await f.publishMessages([{ ...message, sessionId: 'b' }], [{ ...run, sessionId: 'b' }]);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(f.host.querySelector('.message.user')!.textContent).toContain(
        'ordinary original input',
      );
      for (const unrelated of [
        { ...run, originStoreId: 'another-store' },
        { ...run, sessionId: 'b' },
        { ...run, id: 'another-run' },
        { ...run, originCommandId: 'another-command' },
      ]) {
        await f.publishMessages([message], [unrelated]);
        expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
        const entries = [...f.host.querySelectorAll('[data-conversation-entry-key]')];
        expect(
          new Set(entries.map((entry) => entry.getAttribute('data-conversation-entry-key'))).size,
        ).toBe(entries.length);
        expect(f.host.body.textContent).toContain('ordinary original input');
        expect(f.host.body.textContent).toContain('durable original input');
      }
      await f.publishMessages([message], [run]);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(f.host.querySelector('.message.user')!.textContent).toContain(
        'durable original input',
      );
      expect(f.host.body.textContent).not.toContain('ordinary original input');
      expect(f.host.querySelector('.delivery-status')).toBeNull();
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
      await f.click('Other B');
      await f.click('Original A');
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(f.host.querySelector('.message.user')!.textContent).toContain(
        'durable original input',
      );
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('a second saved ordinary input replaces delivery before its Run enters the View', async () => {
    const first: Message = {
      id: 'prior-user',
      sessionId: 'a',
      runId: 'prior-run',
      seq: '1',
      role: 'user',
      status: 'complete',
      content: 'same explicit input',
      originCommandId: 'prior-command',
      sourceIds: ['prior-command'],
    };
    const f = fixture(true, true, 'accept_edits', { messages: [first], runs: [] });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined;
    bridge.request = async (input) => {
      if (input.method !== 'submit') return request(input);
      submitted = input;
      f.calls.push(input);
      return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit(first.content, '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
      const second: Message = {
        ...first,
        id: 'second-user',
        runId: 'second-run',
        seq: '2',
        originCommandId: submitted!.intent.commandId,
        sourceIds: [submitted!.intent.commandId],
      };
      // An inherited record with the same command spelling is not this Store's input.
      await f.publishMessages(
        [
          first,
          {
            ...second,
            originMessage: {
              storeId: 'source-store',
              sessionId: 'source-session',
              messageId: 'source-message',
              runId: 'source-run',
            },
          },
        ],
        [],
      );
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(3);
      await f.publishMessages([first, second], []);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
      expect(f.host.querySelector('.delivery-status')).toBeNull();
      await f.click('Other B');
      await f.click('Original A');
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('a same-session active sidebar row preserves Stop before and during selected-Run confirmation', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let backgroundUnavailable = false;
    const stops: Extract<NativeRequest, { method: 'caller.prepare' }>[] = [];
    bridge.request = async (input) => {
      if (input.method === 'caller.prepare' && input.intent.kind === 'command.cancel') {
        stops.push(input);
        return undefined as never;
      }
      if (input.method === 'caller.submit') return undefined as never;
      const value = await request(input);
      if (input.method === 'submit')
        return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
      if (input.method === 'state' && backgroundUnavailable)
        return { ...(value as NativeState), backgroundUnavailable: true };
      return value;
    };
    const action = () => f.host.querySelector<HTMLButtonElement>('.composer-action')!;
    const isStop = () => action()?.classList.contains('stop-action');
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('prepare an original reply', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      await f.until(() => action()?.disabled && !action()?.hasAttribute('aria-busy'));
      expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');
      expect(isStop()).toBe(false);
      const original = f.calls.find((input) => input.method === 'submit')!;
      const run: Run = {
        id: 'retained-stop-run',
        sessionId: 'a',
        originStoreId: 'store',
        originCommandId: original.intent.commandId,
        configuration: chatRunConfiguration(),
        status: 'running',
        isActive: true,
        createdAt: Date.now(),
        finishedAt: null,
        reason: null,
      };
      await f.publishTime('b', Date.now(), 'other-running', true);
      expect(isStop()).toBe(false);
      await f.publishTime('a', Date.now(), run.id, true);
      await f.until(isStop);
      expect(action().disabled).toBe(true);
      expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');
      await act(async () => action().click());
      expect(stops).toEqual([]);

      await f.publishMessages([], [run]);
      await f.until(() => isStop() && !action().disabled);
      backgroundUnavailable = true;
      await f.refreshFacts();
      await f.until(() => isStop() && action().disabled);
      await act(async () => action().click());
      expect(stops).toEqual([]);

      backgroundUnavailable = false;
      await f.refreshFacts();
      await f.until(() => isStop() && !action().disabled);
      await act(async () => action().click());
      expect(stops).toHaveLength(1);
      expect(stops[0]).toMatchObject({
        sessionId: 'a',
        intent: {
          kind: 'command.cancel',
          expectedStoreId: 'store',
          targetCommandId: original.intent.commandId,
        },
      });

      await f.publishTime('a', Date.now(), run.id, false);
      await f.publishMessages([], [{ ...run, status: 'completed', isActive: false }]);
      await f.until(() => !isStop());
    } finally {
      await f.close();
    }
  });

  test('an original pending input precedes its Run status and reply while saved user history is delayed', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined;
    let release: (() => void) | undefined;
    bridge.request = async (input) => {
      const result = await request(input);
      if (input.method !== 'submit') return result;
      submitted = input;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
    };
    const assertUserFirst = () => {
      const user = f.host.querySelector('.message.user');
      const turn = f.host.querySelector('.agent-turn');
      expect(user).not.toBeNull();
      expect(turn).not.toBeNull();
      expect(
        user!.compareDocumentPosition(turn!) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('original before its reply', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      expect(f.host.querySelector('.composer-action')?.getAttribute('aria-busy')).toBe('true');
      expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');
      assertUserFirst();
      const commandId = submitted!.intent.commandId;
      const active = {
        id: 'early-observed-run',
        configuration: chatRunConfiguration(),
        sessionId: 'a',
        originStoreId: 'store',
        originCommandId: commandId,
        status: 'running',
        isActive: true,
        createdAt: Date.now(),
        finishedAt: null,
        reason: null,
      } as Run;
      // Main can observe a Run before either the submit response or user history arrives.
      await f.publishMessages([], [active]);
      assertUserFirst();
      expect(f.host.querySelector('.conversation-turn-notice')).toBeNull();
      expect(f.host.querySelector('.agent-turn-running')?.textContent).toMatch(/^进行中/);
      expect(f.host.querySelector('.composer-action')?.hasAttribute('aria-busy')).toBe(false);
      expect(f.host.querySelector('.composer-action')?.getAttribute('aria-label')).toBe('停止任务');
      expect(f.host.querySelector('.message.user.sending')).toBeNull();
      await f.publishMessages([], []);
      expect(f.host.querySelector('.composer-action')?.hasAttribute('aria-busy')).toBe(false);
      expect(f.host.querySelector('.message.user.sending')).toBeNull();
      await f.publishMessages([], [active]);
      await act(async () => release?.());
      assertUserFirst();
      const reply: Message = {
        id: 'early-observed-reply',
        role: 'assistant',
        status: 'complete',
        sessionId: 'a',
        runId: active.id,
        seq: '2',
        content: 'actual original reply',
      };
      await f.publishMessages([reply], [active]);
      assertUserFirst();
      expect(f.host.querySelector('.agent-turn-running')?.textContent).toMatch(/^进行中/);
      expect(f.host.querySelector('.message.assistant')?.textContent).toContain(
        'actual original reply',
      );
      await f.publishMessages(
        [
          {
            id: 'late-saved-user',
            role: 'user',
            status: 'complete',
            sessionId: 'a',
            runId: active.id,
            seq: '1',
            content: submitted!.intent.content,
            sourceIds: [commandId],
          },
          reply,
        ],
        [{ ...active, status: 'completed', isActive: false, finishedAt: Date.now() }],
      );
      assertUserFirst();
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
    } finally {
      await act(async () => release?.());
      await f.close();
    }
  });
}
