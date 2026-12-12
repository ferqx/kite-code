import { expect, test } from 'bun:test';
import type { Message, Run } from '@kite-ai/client';
import { act } from 'react';
import type {
  NativeBridge,
  NativeCallerMetadata,
  NativeRequest,
  NativeState,
} from '../../../src/native-bridge';
import { desktopConversationMessages } from '../../../src/native-presentation';
import { nextDesktopPresentation, promptValue } from '../../native-page-dom.fixture';
import { chatRunConfiguration, fixture, NativeDesktop } from './fixture';

export function registerHandoffTests() {
  test('one human input keeps its original position before interpretation and business replies, including identical independent inputs and a cold mount', async () => {
    const text = 'Identical original input with complete attachment';
    const rows: Message[] = [];
    const expected: Message[] = [];
    for (const [index, tag] of ['first', 'second'].entries()) {
      const base = index * 4;
      const humanInput = { inputCommandId: `raw-${tag}`, publicCommandId: `public-${tag}` };
      const processing: Message = {
        id: `processing-${tag}`,
        seq: String(base + 1),
        sessionId: 'a',
        runId: null,
        role: 'user',
        status: 'complete',
        content: text,
        humanInput: { ...humanInput, duplicateOfMessageId: `business-${tag}` },
      };
      const interpretation: Message = {
        id: `interpretation-${tag}`,
        seq: String(base + 2),
        sessionId: 'a',
        runId: null,
        role: 'assistant',
        status: 'complete',
        content: `Interpretation reply for ${tag} input`,
      };
      const business: Message = {
        ...processing,
        id: `business-${tag}`,
        seq: String(base + 3),
        humanInput,
        sourceIds: [`business-command-${tag}`],
        originCommandId: `business-command-${tag}`,
        inputKind: 'input.follow_up',
        files: [{ name: `${tag}-complete.txt`, uri: `file:///workspace/${tag}-complete.txt` }],
      };
      const response: Message = {
        ...interpretation,
        id: `reply-${tag}`,
        seq: String(base + 4),
        content: `Business reply for ${tag} input`,
      };
      rows.push(processing, interpretation, business, response);
      expected.push(business, interpretation, response);
    }
    const projected = desktopConversationMessages(rows);
    // The complete actual business Message occupies the earlier display position;
    // its immutable identity, sequence, provenance and attachment references survive.
    expect(projected).toEqual(expected);
    expect(projected[0]).toBe(rows[2]);
    expect(projected[0]?.files).toEqual([
      { name: 'first-complete.txt', uri: 'file:///workspace/first-complete.txt' },
    ]);
    expect(projected[3]).toBe(rows[6]);
    const expectOrder = (host: Document) => {
      const visible = [...host.querySelectorAll('.message.user, .message.assistant')];
      expect(visible).toHaveLength(6);
      expect(
        visible.map((message) => (message.classList.contains('user') ? 'user' : 'assistant')),
      ).toEqual(['user', 'assistant', 'assistant', 'user', 'assistant', 'assistant']);
      for (const [index, tag] of ['first', 'second'].entries()) {
        const start = index * 3;
        expect(visible[start]?.textContent).toContain(text);
        expect(visible[start + 1]?.textContent).toContain(`Interpretation reply for ${tag} input`);
        expect(visible[start + 2]?.textContent).toContain(`Business reply for ${tag} input`);
      }
    };
    const f = fixture(true, true, 'accept_edits');
    let snapshot: ReturnType<typeof f.snapshot> | undefined;
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.publishMessages(rows.slice(0, 2), []);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(
        f.host.querySelectorAll('.message.user, .message.assistant')[0]?.textContent,
      ).toContain(text);
      await f.publishMessages(rows, []);
      expectOrder(f.host);
      snapshot = f.snapshot();
      expect(snapshot.messages).toEqual(rows);
    } finally {
      await f.close();
    }
    const cold = fixture(true, true, 'accept_edits', { messages: snapshot!.messages });
    try {
      await act(async () => cold.root.render(<NativeDesktop />));
      await cold.click('Original A');
      expectOrder(cold.host);
      expect(cold.calls.some((call) => ['conversation.send', 'submit'].includes(call.method))).toBe(
        false,
      );
      expect(cold.snapshot().messages).toEqual(rows);
    } finally {
      await cold.close();
    }
  });

  test('ordinary history preserves independent identical inputs and processing with clarification but no business message', async () => {
    const user = (id: string, seq: string, inputCommandId: string, content: string): Message => ({
      id,
      seq,
      sessionId: 'a',
      runId: null,
      role: 'user',
      status: 'complete',
      content,
      humanInput: { inputCommandId, publicCommandId: `public-${inputCommandId}` },
    });
    const f = fixture(true, true, 'accept_edits', {
      messages: [
        {
          ...user('processing-one', '1', 'raw-one', 'Identical actual input'),
          humanInput: {
            inputCommandId: 'raw-one',
            publicCommandId: 'public-raw-one',
            duplicateOfMessageId: 'business-one',
          },
        },
        user('business-one', '2', 'raw-one', 'Identical actual input'),
        user('business-two', '3', 'raw-two', 'Identical actual input'),
        user('processing-unresolved', '4', 'raw-three', 'Please clarify which work'),
        {
          id: 'clarification',
          seq: '5',
          sessionId: 'a',
          runId: null,
          role: 'assistant',
          status: 'complete',
          content: 'Which original work should receive this input?',
        },
        {
          ...user(
            'processing-with-unread-replacement',
            '6',
            'raw-four',
            'Retained while replacement is unavailable',
          ),
          humanInput: {
            inputCommandId: 'raw-four',
            publicCommandId: 'public-raw-four',
            duplicateOfMessageId: 'business-not-in-reading',
          },
        },
      ],
    });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      const users = [...f.host.querySelectorAll('.message.user')];
      expect(users).toHaveLength(4);
      expect(
        users.filter((message) => message.textContent?.includes('Identical actual input')),
      ).toHaveLength(2);
      expect(
        users.filter((message) => message.textContent?.includes('Please clarify which work')),
      ).toHaveLength(1);
      expect(
        users.filter((message) =>
          message.textContent?.includes('Retained while replacement is unavailable'),
        ),
      ).toHaveLength(1);
      expect(f.host.querySelector('.message.assistant')?.textContent).toContain(
        'Which original work should receive this input?',
      );
      expect(f.calls.some((call) => ['conversation.send', 'submit'].includes(call.method))).toBe(
        false,
      );
    } finally {
      await f.close();
    }
  });

  test('sealed Fork history combines only its own proven processing and business copies', async () => {
    const processing: Message = {
      id: 'fork-processing',
      sessionId: 'a',
      runId: null,
      seq: '1',
      role: 'user',
      status: 'complete',
      content: 'One original input in sealed history',
      originMessage: {
        storeId: 'source-store',
        sessionId: 'source-session',
        messageId: 'source-processing',
        runId: 'source-processing-run',
      },
      humanInput: {
        inputCommandId: 'source-input',
        publicCommandId: 'source-public',
        duplicateOfMessageId: 'fork-business',
      },
    };
    const business: Message = {
      ...processing,
      id: 'fork-business',
      seq: '2',
      originMessage: {
        ...processing.originMessage!,
        messageId: 'source-business',
        runId: 'source-business-run',
      },
      humanInput: { inputCommandId: 'source-input', publicCommandId: 'source-public' },
    };
    const f = fixture(true, true, 'accept_edits', { messages: [processing, business] });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(f.host.querySelector('.message.user')?.textContent).toContain(processing.content);
      await f.publishMessages(
        [
          processing,
          { ...business, originMessage: { ...business.originMessage!, storeId: 'foreign-store' } },
        ],
        [],
      );
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
      expect(f.calls.some((call) => ['conversation.send', 'submit'].includes(call.method))).toBe(
        false,
      );
    } finally {
      await f.close();
    }
  });

  test('returning to a still-pending first submission enters the created Session when its original receipt arrives', async () => {
    const f = fixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('original pending return');
      await f.chooseModel();
      await f.click('发送首条消息');
      await f.click('定时任务');
      await f.click('新对话');
      expect(f.host.querySelector('.message.user')!.textContent).toContain(
        'original pending return',
      );
      const send = await f.resolve('accepted');
      expect(f.selected()).toBe(send.creation.sessionId);
      expect(f.host.querySelector('.new-conversation-welcome')).toBeNull();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
      expect(f.host.querySelector('.delivery-status')).toBeNull();
      expect(f.host.body.textContent).not.toContain('打开本次会话');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('leaving a delayed first selection or history read preserves the newer Session and draft without replaying input', async () => {
    for (const delay of ['selection', 'history'] as const) {
      const f = fixture(true);
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('在 Workspace 中新建对话');
        await f.edit('original delayed first input');
        await f.chooseModel();
        await f.click('发送首条消息');
        if (delay === 'selection') f.holdSelection();
        else f.holdHistory();
        await f.resolve('accepted');
        const placeholder = f.host.querySelector('.message.user');
        if (delay === 'history') {
          expect(placeholder?.textContent).toContain('original delayed first input');
          f.holdSelection();
        }
        await f.click('Other B');
        if (delay === 'history') {
          expect(f.host.querySelector('.breadcrumb strong')?.textContent).toBe('Other B');
          expect(f.host.querySelector('.conversation-loading')).not.toBeNull();
          expect(f.host.querySelector('.message.user')).toBeNull();
          expect(f.host.body.textContent).not.toContain('original delayed first input');
          expect(placeholder?.isConnected).toBe(false);
          expect(
            f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
          ).toBe(true);
          await f.releaseSelection();
        }
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
        if (delay === 'selection') await f.releaseSelection();
        else await f.releaseHistory();
        expect(f.selected()).toBe('b');
        expect(f.host.querySelector('.breadcrumb strong')?.textContent).toBe('Other B');
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
        expect(f.host.querySelector('.new-conversation-welcome')).toBeNull();
        expect(f.host.querySelector('.message.user')?.textContent ?? '').not.toContain(
          'original delayed first input',
        );
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
        expect(f.calls.filter((call) => call.method === 'submit')).toEqual([]);
      } finally {
        await f.close();
      }
    }
  });

  test('unknown first creation blocks resend and only queries original before an explicit same-Session retry', async () => {
    const f = fixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('unknown raw');
      await f.chooseModel();
      await f.click('发送首条消息');
      const send = await f.resolve('unknown', false);
      expect(promptValue(f.input())).toBe('unknown raw');
      expect(
        (f.host.querySelector('[aria-label="发送首条消息"]') as HTMLButtonElement).disabled,
      ).toBe(true);
      await f.until(() => f.calls.some((call) => call.method === 'conversation.lookup'));
      expect(f.host.body.textContent).not.toContain('查询原首次提交');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toEqual([
        { method: 'conversation.lookup', generation: 1, commandId: send.intent.commandId },
      ]);
      expect(f.selected()).toBe(send.creation.sessionId);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('unknown raw');
      await f.click('发送明确的新轮次');
      const retry = [...f.calls]
        .reverse()
        .find((call) => call.method === 'conversation.send') as Extract<
        NativeRequest,
        { method: 'conversation.send' }
      >;
      expect(retry.creation).toEqual(send.creation);
      expect(retry.intent.commandId).not.toBe(send.intent.commandId);
      expect(retry.intent.content).toBe('unknown raw');
      await f.resolve('accepted');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
    } finally {
      await f.close();
    }
  });

  test('a lost retry response restores original text and prevents a second input POST until its original is checked', async () => {
    const f = fixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('retry original raw');
      await f.chooseModel();
      await f.click('发送首条消息');
      const original = await f.resolve('failed');
      expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
      f.loseNextResponse();
      await f.click('发送明确的新轮次');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('retry original raw');
      expect(
        (f.host.querySelector('[aria-label="发送明确的新轮次"]') as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
      expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
      await f.until(() => f.calls.some((call) => call.method === 'conversation.lookup'));
      expect(f.host.body.textContent).not.toContain('查询原首次提交');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
      expect(f.selected()).toBe(original.creation.sessionId);
      await f.click('发送明确的新轮次');
      const retry = [...f.calls]
        .reverse()
        .find((call) => call.method === 'conversation.send') as Extract<
        NativeRequest,
        { method: 'conversation.send' }
      >;
      expect(retry.creation).toEqual(original.creation);
      await f.resolve('accepted');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
    } finally {
      await f.close();
    }
  });

  test('Auto changes to Request Approval only through an explicit current Session choice', async () => {
    const f = fixture(true, true, 'auto');
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      const permission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
      expect(permission.getAttribute('aria-label')).toBe('Permission: Auto');
      expect(f.calls.filter((call) => call.method === 'permission.mode')).toHaveLength(0);
      await act(async () => {
        permission.focus();
        permission.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await act(async () => {
        const choices = f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
        expect(choices).toHaveLength(3);
        choices[0]!.click();
      });
      expect(f.calls.filter((call) => call.method === 'permission.mode')).toEqual([
        expect.objectContaining({
          mode: 'accept_edits',
          makeDefault: false,
          generation: 1,
          observationId: 1,
        }),
      ]);
      expect(permission.getAttribute('aria-label')).toBe('Permission: Request Approval');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);
    } finally {
      await f.close();
    }
  }, 20000);

  test('first Session input stays in its created Session without a separate project scope confirmation or implicit retry', async () => {
    const f = fixture(true, false);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      expect(f.host.querySelector('[role="dialog"]')).toBeNull();
      expect(f.calls.filter((call) => call.method === 'permission.trust')).toHaveLength(0);
      await f.edit('first input stays in its created Session');
      await f.chooseModel();
      await f.click('发送首条消息');
      const original = await f.resolve('failed', true, 'workspace_trust_stale');
      expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
      expect(f.selected()).toBe(original.creation.sessionId);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe(original.intent.content);
      expect(f.host.querySelector('[aria-label="项目读取授权"]')).toBeNull();
      expect(f.host.body.textContent).not.toContain('确认项目读取范围');
      expect(f.host.querySelector('[role="dialog"]')).toBeNull();
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(
        f.calls.filter(
          (call) => call.method === 'permission.trust' || call.method === 'permission.mode',
        ),
      ).toHaveLength(0);
      await f.click('发送明确的新轮次');
      const retry = f.calls.filter((call) => call.method === 'conversation.send').at(-1)!;
      expect(retry.creation).toEqual(original.creation);
      expect(retry.intent.content).toBe(original.intent.content);
      await f.resolve('accepted');
      expect(f.selected()).toBe(original.creation.sessionId);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
      expect(f.calls.filter((call) => call.method === 'permission.trust')).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('opening an untrusted Session permits explicit mode selection without a scope dialog and preserves drafts across reopening', async () => {
    const f = fixture(true, false);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('private A', '当前会话私有草稿');
      const permission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
      expect(permission.disabled).toBe(false);
      expect(f.host.querySelector('[role="dialog"]')).toBeNull();
      expect(f.host.body.textContent).not.toContain('确认项目读取范围');
      expect(
        f.calls.filter((call) =>
          ['permission.trust', 'permission.mode', 'submit', 'conversation.send'].includes(
            call.method,
          ),
        ),
      ).toHaveLength(0);
      await act(async () => {
        permission.focus();
        permission.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await act(async () =>
        f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[1]!.click(),
      );
      expect(f.calls.filter((call) => call.method === 'permission.mode')).toEqual([
        {
          method: 'permission.mode',
          generation: 1,
          observationId: 1,
          mode: 'auto',
          makeDefault: false,
        },
      ]);
      f.changeTrustScope('new exact external scope /host/changed');
      await f.refreshFacts();
      expect(f.host.querySelector('[role="dialog"]')).toBeNull();
      await f.click('Other B');
      await f.edit('private B', '当前会话私有草稿');
      await f.click('Original A');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('private A');
      expect(f.host.querySelector('[data-permission-trigger]')?.getAttribute('aria-label')).toBe(
        'Permission: Auto',
      );
      expect(f.host.querySelector('[role="dialog"]')).toBeNull();
      expect(f.host.body.textContent).not.toContain('确认项目读取范围');
      await f.click('Other B');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('private B');
      expect(
        f.calls.filter((call) =>
          ['permission.trust', 'submit', 'conversation.send'].includes(call.method),
        ),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('persisted unknown or failed project access retains the original permission lookup without a scope dialog or implicit submission', async () => {
    const f = fixture(true, false);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let phase: 'unknown' | 'failed' = 'unknown';
    bridge.request = async (input) => {
      const result = await request(input);
      if (input.method !== 'state') return result;
      return {
        ...(result as NativeState),
        permissionSubmissions: [
          {
            sessionId: 'a',
            rootSessionId: 'a',
            workspaceId: 'w',
            kind: 'workspace.trust',
            phase,
            ...(phase === 'failed' ? { error: 'workspace_trust_stale' } : {}),
            intent: {
              expectedStoreId: 'store',
              commandId: 'original-trust',
              trusted: true,
              ifRevision: '0',
              canonicalIdentity: 'a'.repeat(64),
              externalReadScopeDigest: 'b'.repeat(64),
            },
          },
        ],
      } satisfies NativeState;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('unsent exact draft', '当前会话私有草稿');
      await f.refreshFacts();
      const notice = () => f.host.querySelector<HTMLElement>('[aria-label="项目授权结果"]');
      expect(notice()).toBeNull();
      expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
        true,
      );
      expect(f.host.querySelector('[role="dialog"]')).toBeNull();
      await f.until(() => f.calls.some((call) => call.method === 'lookupPermission'));
      expect(f.host.body.textContent).not.toContain('查询原权限选择');
      expect(f.calls.filter((call) => call.method === 'lookupPermission')).toEqual([
        { method: 'lookupPermission', generation: 1, commandId: 'original-trust' },
      ]);
      phase = 'failed';
      await f.refreshFacts();
      expect(notice()).toBeNull();
      expect(f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!.disabled).toBe(
        false,
      );
      expect(f.host.body.textContent).not.toContain('original-trust');
      expect(f.host.body.textContent).not.toContain('确认项目读取范围');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('unsent exact draft');
      expect(
        f.calls.filter((call) =>
          ['permission.trust', 'permission.mode', 'submit', 'conversation.send'].includes(
            call.method,
          ),
        ),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('MCP and Skills share the settings content column, Escape closes details first, and tab changes preserve the conversation draft', async () => {
    const f = fixture();
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const originalRequest = bridge.request;
    bridge.request = async (input) => {
      const result = await originalRequest(input);
      if (input.method === 'attach' || input.method === 'state' || input.method === 'select') {
        const state = result as NativeState;
        return { ...state, selection: { ...state.selection!, canReadSkills: true } };
      }
      if (input.method === 'settings.userMcp.read')
        return {
          kind: 'settings.userMcp',
          observationId: 1,
          storeId: 'store',
          canWrite: true,
          errors: [],
          sources: [
            {
              id: `mcp-${'a'.repeat(64)}`,
              name: 'server',
              transport: 'http',
              address: 'https://mcp.example.test',
              enabled: true,
              configured: true,
              diagnostics: [],
              authentication: { policy: 'none', status: 'none', loginAllowed: false },
              connection: { state: 'disconnected', generation: null, toolCount: null },
            },
          ],
        };
      if (input.method === 'settings.skills.open')
        return {
          kind: 'settings.skills.page',
          readId: input.readId,
          scope: {
            generation: input.generation,
            storeId: 'store',
          },
          page: {
            version: 1,
            storeId: 'store',
            scope: 'user',
            revision: 'b'.repeat(64),
            availability: 'available',
            reason: null,
            entries: [
              {
                id: 'shell-skill',
                name: 'Shell Skill',
                description: 'Complete skill summary',
                version: 'c'.repeat(64),
                source: { scope: 'user', origin: 'configured' },
                enabled: true,
                state: 'available',
                reason: null,
                requiredCapabilities: [],
                missingCapabilities: [],
              },
            ],
            nextAfterId: null,
            complete: true,
          },
        };
      return result;
    };
    const pressEscape = async () => {
      await act(async () =>
        f.host.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    };
    const openSettings = async () => {
      await f.click('打开设置');
    };
    const conversationReads = () =>
      f.calls.filter((input) =>
        ['attach', 'select', 'messages', 'draft.read'].includes(input.method),
      );
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('unchanged extension-settings draft 雪🙂', '当前会话私有草稿');
      const draft = f.input('当前会话私有草稿');
      const reads = [...conversationReads()];
      const catchUp = expect.objectContaining({
        method: 'messages',
        sessionId: 'a',
        afterSeq: '0',
      });
      const dialog = () => f.host.querySelector('.desktop-settings-dialog')!;
      const shell = () => dialog().querySelector('.desktop-settings')!;
      const main = () => shell().querySelector('.settings-content')!;
      const rail = () => shell().querySelector('.settings-editor-panel')!;
      const clickSetting = (group: '设置分类' | '插件分类', label: string) =>
        act(async () => {
          const buttons = dialog().querySelectorAll<HTMLButtonElement>(
            `[aria-label="${group}"] button`,
          );
          const button = [...buttons].find((item) => item.textContent === label);
          expect(button).toBeDefined();
          if (button!.getAttribute('role') === 'tab') {
            button!.dispatchEvent(
              new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
            );
          } else button!.click();
        });
      const openAddMcp = async () => {
        const trigger = main().querySelector<HTMLButtonElement>(
          '[aria-label="插件设置"] header button[aria-haspopup="menu"]',
        )!;
        expect(trigger.textContent).toBe('添加');
        await act(async () => {
          trigger!.focus();
          trigger!.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
          );
        });
        await act(async () => {
          const add = [...dialog().querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
            (item) => item.textContent === '添加自定义 MCP',
          )!;
          add.focus();
          add.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
          );
        });
        return trigger;
      };
      await openSettings();
      await clickSetting('设置分类', '插件');
      await clickSetting('插件分类', 'MCP');
      expect(main().parentElement?.classList.contains('native-settings-workspace')).toBe(true);
      expect(rail()).toBe(main().parentElement!.lastElementChild!);
      expect(rail().parentElement === main().parentElement).toBe(true);
      expect(main().querySelector('form, .right-sidebar')).toBeNull();
      expect(rail().childElementCount).toBe(0);
      // The dropdown restores focus to its trigger on close. Verify the
      // form receives focus when opened and can be left from the actual field.
      const focused: string[] = [];
      f.host.addEventListener('focusin', (event) => {
        const label = (event.target as HTMLElement)?.getAttribute('aria-label');
        if (label) focused.push(label);
      });
      const addTrigger = await openAddMcp();
      expect(
        rail().querySelector('.right-sidebar form[aria-label="Add MCP source"]'),
      ).not.toBeNull();
      expect(main().querySelector('form')).toBeNull();
      expect(focused).toContain('Name');
      const name = rail().querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
      await act(async () => name.focus());
      expect(f.host.activeElement === name).toBe(true);
      await pressEscape();
      expect(rail().childElementCount).toBe(0);
      expect(f.host.activeElement).toBe(addTrigger);
      expect(f.host.querySelector('.desktop-settings-dialog')).not.toBeNull();
      await pressEscape();
      expect(f.host.querySelector('.desktop-settings-dialog') === null).toBe(true);
      await openSettings();
      await clickSetting('设置分类', '插件');
      await openAddMcp();
      await clickSetting('插件分类', '技能');
      expect(rail().childElementCount).toBe(0);
      expect(main().querySelector('[aria-label="Skills 目录"]')).not.toBeNull();
      await f.click('查看 Shell Skill 详情');
      expect(rail().querySelector('.right-sidebar h3')?.textContent).toBe('Shell Skill');
      expect(rail().textContent).toContain('Complete skill summary');
      expect(main().querySelector('.right-sidebar')).toBeNull();
      expect(rail().querySelector('form, input, textarea')).toBeNull();
      expect(f.host.activeElement?.tagName).toBe('H3');
      await pressEscape();
      expect(rail().childElementCount).toBe(0);
      expect(f.host.querySelector('.desktop-settings-dialog')).not.toBeNull();
      expect(f.host.activeElement?.getAttribute('aria-label')).toBe('查看 Shell Skill 详情');
      await f.click('查看 Shell Skill 详情');
      await clickSetting('插件分类', 'MCP');
      expect(rail().childElementCount).toBe(0);
      await f.click('管理 server');
      expect(rail().querySelector('.right-sidebar[aria-label="server"]')).not.toBeNull();
      expect(conversationReads()).toEqual([...reads, catchUp]);
      await f.click('关闭设置');
      expect(f.host.querySelector('.settings-editor-panel')).toBeNull();
      expect(f.input('当前会话私有草稿') === draft).toBe(true);
      expect(promptValue(draft)).toBe('unchanged extension-settings draft 雪🙂');
      expect(conversationReads()).toEqual([...reads, catchUp, catchUp]);
      expect(f.selected()).toBe('a');
      expect(
        f.calls.some((input) =>
          ['settings.userMcp.submit', 'settings.userMcp.cancel', 'conversation.send'].includes(
            input.method,
          ),
        ),
      ).toBe(false);
      expect(f.calls.some((input) => input.method === 'settings.userMcp.close')).toBe(true);
      expect(f.calls.filter((input) => input.method === 'settings.skills.open')).toHaveLength(1);
      expect(f.calls.filter((input) => input.method === 'settings.skills.close')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('first accepted input surfaces a later pre-Run rejection once and retries only explicitly', async () => {
    const f = fixture(false, true, 'accept_edits', { firstHumanInput: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge,
      originalRequest = bridge.request.bind(bridge);
    const inputs = new Map<string, NativeState['inputSubmissions'][number]>();
    let rejectReady = false;
    bridge.request = async (input) => {
      if (input.method === 'conversation.send') {
        inputs.set(input.intent.commandId, {
          sessionId: input.creation.sessionId,
          intent: input.intent,
          phase: 'accepted',
          command: {
            id: input.intent.commandId,
            sessionId: input.creation.sessionId,
            kind: 'run.start',
            originStoreId: 'store',
            status: 'accepted',
            receipt: null,
            cancelRequestedAt: null,
          },
        });
      }
      if (input.method === 'lookupInput' || input.method === 'conversation.lookup') {
        f.calls.push(input);
        const row = inputs.get(input.commandId)!;
        if (rejectReady)
          inputs.set(input.commandId, {
            ...row,
            phase: 'rejected',
            error: 'shell_asset_unavailable',
            command: {
              ...row.command!,
              status: 'rejected',
              receipt: { reason: 'shell_asset_unavailable' },
            },
          });
        const observed = inputs.get(input.commandId)!;
        if (input.method === 'conversation.lookup') {
          const send = f.calls.find(
            (call) =>
              call.method === 'conversation.send' && call.intent.commandId === input.commandId,
          ) as Extract<NativeRequest, { method: 'conversation.send' }>;
          return {
            kind: 'conversation',
            commandId: input.commandId,
            stage: 'input',
            phase: observed.phase === 'rejected' ? 'failed' : 'accepted',
            creation: { input: send.creation, phase: 'created' },
            input: observed,
            code: observed.error,
          };
        }
        return observed;
      }
      const value = await originalRequest(input);
      return value && 'generation' in value
        ? { ...value, inputSubmissions: [...inputs.values()] }
        : value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.click('在 Workspace 中新建对话');
      await f.edit('你好');
      await f.chooseModel();
      await f.click('发送首条消息');
      const first = await f.resolve('accepted');
      const saved = f.snapshot();
      await f.publishMessages(
        saved.messages.map((message) => ({ ...message, runId: null })),
        [],
      );
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(f.host.querySelector('.turn-failure[role="alert"]')).toBeNull();
      rejectReady = true;
      await f.refreshFacts();
      await f.until(() => !!f.host.querySelector('.native-toast-card'));
      const failure = f.host.querySelector('.native-toast-card');
      expect(f.host.querySelector('.response-status')).toBeNull();
      expect(f.host.querySelector('.turn-failure[role="alert"]')).toBeNull();
      expect(failure?.textContent).toContain('本地执行环境尚未就绪，请恢复后重新发送。');
      expect(f.host.body.textContent).not.toContain('shell_asset_unavailable');
      expect(f.host.body.textContent).not.toContain('"reason"');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('你好');
      expect(f.calls.filter((input) => input.method === 'conversation.send')).toHaveLength(1);
      expect(
        f.calls.some(
          (input) =>
            ['lookupInput', 'conversation.lookup'].includes(input.method) &&
            'commandId' in input &&
            input.commandId === first.intent.commandId,
        ),
      ).toBe(true);
      await f.click('Other B');
      expect(f.host.querySelector('.native-toast-card')).toBeNull();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      await act(async () => {
        [...f.host.querySelectorAll<HTMLButtonElement>('.session-row')]
          .find((row) => row.textContent?.includes('新对话'))!
          .click();
        await nextDesktopPresentation(f.dom);
      });
      expect(f.host.querySelector('.native-toast-card')).toBeNull();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('你好');
      rejectReady = false;
      await f.click('发送明确的新轮次');
      const retry = [...f.calls]
        .reverse()
        .find((input) => input.method === 'conversation.send') as Extract<
        NativeRequest,
        { method: 'conversation.send' }
      >;
      expect(retry.creation).toEqual(first.creation);
      expect(retry.intent.commandId).not.toBe(first.intent.commandId);
      expect(f.calls.filter((input) => input.method === 'conversation.send')).toHaveLength(2);
      await f.resolve('accepted');
      expect(f.host.querySelector('.turn-failure[role="alert"]')).toBeNull();
      expect(f.host.querySelector('.native-toast-card')).toBeNull();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
    } finally {
      await f.close();
    }
  });

  test.each([
    true,
    false,
  ])('cold accepted caller records converge to a pre-Run rejection without replaying it (persisted input: %s)', async (persistedInput) => {
    const commandId = 'cold-accepted-original';
    const f = fixture(false, true, 'accept_edits', {
      messages: persistedInput
        ? [
            {
              id: 'cold-saved-user',
              sessionId: 'a',
              runId: null,
              seq: '1',
              role: 'user',
              status: 'complete',
              content: '你好',
              humanInput: { inputCommandId: 'raw-original', publicCommandId: commandId },
            },
          ]
        : [],
      runs: [],
    });
    const record: NativeCallerMetadata = {
      scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
      subjectId: 'user',
      request: { kind: 'run.start', commandId, expectedStoreId: 'store' },
      target: { kind: 'session', id: 'a' },
      phase: 'accepted',
      bodyDigest: 'a'.repeat(64),
      requestDigest: 'b'.repeat(64),
    };
    const bridge = f.dom.window.kiteNative! as NativeBridge,
      originalRequest = bridge.request.bind(bridge);
    bridge.request = async (input) => {
      if (input.method === 'caller.lookup') {
        f.calls.push(input);
        expect(input.commandId).toBe(commandId);
        record.phase = 'rejected';
        return { ...record };
      }
      const value = await originalRequest(input);
      return value && 'generation' in value
        ? { ...value, callerSubmissions: [{ ...record }] }
        : value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.until(() => !!f.host.querySelector('.native-toast-card'));
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(persistedInput ? 1 : 0);
      expect(f.host.body.textContent).not.toContain('从一个想法开始');
      const failure = f.host.querySelector('.native-toast-card');
      expect(failure?.textContent).toContain('发送失败，请检查模型和执行环境后重试。');
      expect(f.host.querySelector('.turn-failure')).toBeNull();
      expect(f.host.body.textContent).not.toContain('shell_asset_unavailable');
      expect(f.calls.filter((input) => input.method === 'caller.lookup')).toHaveLength(1);
      expect(
        f.calls.some((input) =>
          ['conversation.send', 'submit', 'createSession', 'caller.submit'].includes(input.method),
        ),
      ).toBe(false);
      await f.click('Other B');
      expect(f.host.querySelector('.native-toast-card')).toBeNull();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      await f.click('Original A');
      expect(f.host.querySelector('.native-toast-card')).toBeNull();
      expect(f.calls.filter((input) => input.method === 'caller.lookup')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('cold pre-Run rejection stays outside prior history and clears on a later explicit input', async () => {
    const commandId = 'cold-rejected-with-prior-history';
    const priorRun = {
      id: 'prior-successful-run',
      configuration: chatRunConfiguration(),
      sessionId: 'a',
      originStoreId: 'store',
      originCommandId: 'prior-successful-input',
      status: 'completed',
      isActive: false,
      createdAt: 1,
      finishedAt: 2,
      reason: null,
    } as Run;
    const priorMessages: Message[] = [
      {
        id: 'prior-saved-user',
        sessionId: 'a',
        runId: priorRun.id,
        seq: '1',
        role: 'user',
        status: 'complete',
        content: 'prior successful request',
        sourceIds: ['prior-successful-input'],
      },
      {
        id: 'prior-saved-reply',
        sessionId: 'a',
        runId: priorRun.id,
        seq: '2',
        role: 'assistant',
        status: 'complete',
        content: 'prior successful reply',
      },
    ];
    const f = fixture(false, true, 'accept_edits', {
      withoutSelection: true,
      messages: priorMessages,
      runs: [priorRun],
    });
    const record: NativeCallerMetadata = {
      scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
      subjectId: 'user',
      request: { kind: 'run.start', commandId, expectedStoreId: 'store' },
      target: { kind: 'session', id: 'a' },
      phase: 'accepted',
      bodyDigest: 'a'.repeat(64),
      requestDigest: 'b'.repeat(64),
    };
    const bridge = f.dom.window.kiteNative! as NativeBridge,
      originalRequest = bridge.request.bind(bridge);
    let submitted: Extract<NativeRequest, { method: 'submit' }> | undefined;
    bridge.request = async (input) => {
      if (input.method === 'caller.lookup') {
        f.calls.push(input);
        expect(input.commandId).toBe(commandId);
        record.phase = 'rejected';
        return { ...record };
      }
      if (input.method === 'submit') {
        f.calls.push(input);
        submitted = input;
        return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
      }
      const value = await originalRequest(input);
      return value && 'generation' in value
        ? {
            ...value,
            callerSubmissions: [
              { ...record },
              { ...record, scope: { ...record.scope, storeId: 'another-store' } },
            ],
          }
        : value;
    };
    const failure = () => f.host.querySelector('.native-toast-card');
    const expectBefore = (before: Element, after: Element) =>
      expect(
        before.compareDocumentPosition(after) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      f.holdHistory();
      await f.click('Original A');
      await f.releaseHistory();
      await f.until(() => !!failure());
      expect(f.host.querySelectorAll('.native-toast-card')).toHaveLength(1);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(f.host.querySelector('.message.user')?.textContent).toContain(
        'prior successful request',
      );
      const priorReply = [...f.host.querySelectorAll('.message.assistant')].find((message) =>
        message.textContent?.includes('prior successful reply'),
      );
      expect(priorReply).toBeDefined();
      expect(failure()?.closest('.conversation-viewport')).toBeNull();
      expect(f.host.querySelector('.turn-failure')).toBeNull();
      expect(f.host.body.textContent).not.toContain('从一个想法开始');
      expect(
        f.calls.some((input) =>
          ['conversation.send', 'submit', 'createSession', 'caller.submit'].includes(input.method),
        ),
      ).toBe(false);
      await f.click('Other B');
      expect(failure()).toBeNull();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      await f.click('Original A');
      expect(failure()).toBeNull();
      await f.edit('later explicitly submitted request', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      expect(submitted?.intent.kind).toBe('run.start');
      expect(submitted?.intent.commandId).not.toBe(commandId);
      expect(failure()).toBeNull();
      const laterRun = {
        ...priorRun,
        id: 'later-successful-run',
        originCommandId: submitted!.intent.commandId,
      } as Run;
      await f.publishMessages(
        [
          ...priorMessages,
          {
            ...priorMessages[0]!,
            id: 'later-saved-user',
            runId: laterRun.id,
            seq: '3',
            content: submitted!.intent.content!,
            sourceIds: [submitted!.intent.commandId],
          },
          {
            ...priorMessages[1]!,
            id: 'later-saved-reply',
            runId: laterRun.id,
            seq: '4',
            content: 'later successful reply',
          },
        ],
        [priorRun, laterRun],
      );
      const laterInput = [...f.host.querySelectorAll('.message.user')].at(-1)!;
      expect(laterInput.textContent).toContain('later explicitly submitted request');
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
      expect(f.host.querySelector('.turn-failure')).toBeNull();
      expect(failure()).toBeNull();
      expectBefore(priorReply!, laterInput);
      await f.click('Other B');
      expect(failure()).toBeNull();
      await f.click('Original A');
      expect(failure()).toBeNull();
      expect(f.host.querySelector('.turn-failure')).toBeNull();
      expect(f.calls.filter((input) => input.method === 'caller.lookup')).toHaveLength(1);
      expect(f.calls.filter((input) => input.method === 'submit')).toHaveLength(1);
      expect(
        f.calls.some((input) =>
          ['conversation.send', 'createSession', 'caller.submit'].includes(input.method),
        ),
      ).toBe(false);
    } finally {
      await f.releaseHistory();
      await f.close();
    }
  });

  for (const [code, message] of [
    ['workspace_not_found', '未找到所选项目，请重新选择。'],
    ['draft_storage_unavailable', '本地数据暂时无法读取或保存，请先查看当前状态。'],
    ['workspace_storage_unavailable', '本地数据暂时无法读取或保存，请先查看当前状态。'],
    ['service_unavailable', '服务处理此操作时遇到问题，请先查看当前状态。'],
  ])
    test(`ordinary workspace removal reports ${code} once without sending or replacing the draft`, async () => {
      const f = fixture(false, true, 'auto', { withoutSelection: true });
      const bridge = f.dom.window.kiteNative! as NativeBridge;
      const request = bridge.request;
      bridge.request = async (input) => {
        if (input.method === 'workspace.remove') {
          f.calls.push(input);
          throw Error(code);
        }
        return request(input);
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.edit('keep this unsent draft');
        const more = f.host.querySelector<HTMLButtonElement>('.workspace-group .space-more')!;
        await act(async () => {
          more.focus();
          more.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
          );
        });
        await f.click('移除 Workspace');
        expect(f.calls.filter((call) => call.method === 'workspace.remove')).toHaveLength(1);
        expect(f.dom.window.document.querySelectorAll('.native-toast')).toHaveLength(1);
        expect(f.dom.window.document.querySelector('.native-toast')?.textContent).toContain(
          message,
        );
        expect(f.dom.window.document.querySelector('.native-toast')?.textContent).not.toContain(
          code,
        );
        expect(promptValue(f.input())).toBe('keep this unsent draft');
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(0);
        await act(async () =>
          f.dom.window.document
            .querySelector<HTMLButtonElement>('[aria-label="关闭提示"]')!
            .click(),
        );
        expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
        expect(promptValue(f.input())).toBe('keep this unsent draft');
      } finally {
        await f.close();
      }
    });

  test('an applied workspace removal is not relabelled or resubmitted when its directory refresh fails', async () => {
    const f = fixture(false, true, 'auto', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let failDirectory = false;
    bridge.request = async (input) => {
      if (input.method === 'directory' && failDirectory) {
        f.calls.push(input);
        failDirectory = false;
        throw Error('network_outcome_unknown');
      }
      return request(input);
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      const more = f.host.querySelector<HTMLButtonElement>('.workspace-group .space-more')!;
      await act(async () => {
        more.focus();
        more.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await f.click('移除 Workspace');
      failDirectory = true;
      await f.finishWorkspaceRemoval('applied');
      expect(failDirectory).toBe(false);
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
      expect(f.host.body.textContent).not.toContain('移除结果待确认');
      expect(f.host.body.textContent).not.toContain('移除项目遇到问题');
      await f.until(() => f.calls.filter((call) => call.method === 'directory').length >= 3);
      expect(f.calls.filter((call) => call.method === 'workspace.remove')).toHaveLength(1);
      expect(f.dom.window.document.querySelector('.native-toast') === null).toBe(true);
    } finally {
      await f.close();
    }
  });

  for (const order of ['directory-first', 'receipt-first', 'reconnected'] as const) {
    test(`a lost workspace removal reply stays with the original connection during handoff (${order})`, async () => {
      const f = fixture();
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('Original A');
        const more = f.host.querySelector<HTMLButtonElement>('.workspace-group .space-more')!;
        await act(async () => {
          more.focus();
          more.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
          );
        });
        await f.click('移除 Workspace');
        if (order === 'receipt-first') await f.finishWorkspaceRemoval('unknown');
        await f.publishWorkspaceRemoved();
        await f.until(() => !!f.input());
        if (order === 'reconnected') await f.reconnect();
        if (order !== 'receipt-first') await f.finishWorkspaceRemoval('unknown');
        const toast = () => f.host.querySelector('.native-toast');
        if (order === 'reconnected') {
          expect(toast()).toBeNull();
        } else {
          expect(toast()?.textContent).toContain('移除结果待确认。');
          expect(f.host.querySelector('[aria-label="查询项目移除结果"]')).not.toBeNull();
          await f.click('关闭提示');
          await f.refreshFacts();
          expect(toast()).toBeNull();
        }
        expect(f.calls.filter((call) => call.method === 'workspace.remove')).toHaveLength(1);
        expect(f.calls.some((call) => call.method === 'workspace.removal.lookup')).toBe(false);
      } finally {
        await f.close();
      }
    });
  }

  test('workspace removal keeps the conversation clear and retains the original lookup in the sidebar', async () => {
    const f = fixture(false, true, 'auto', { withoutSelection: true });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.edit('保留草稿 雪🙂');
      const editor = f.input()!;
      const row = f.host.querySelector('.workspace-group')!;
      const more = row.querySelector<HTMLButtonElement>('.space-more')!;
      const notices = () =>
        f.host.querySelectorAll('main > [role="status"], main > [role="alert"]');
      const text = () => f.host.body.textContent ?? '';
      await act(async () => {
        more.focus();
        more.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      expect(f.calls.filter((call) => call.method === 'workspace.remove')).toHaveLength(0);
      await f.click('移除 Workspace');
      await f.until(() => f.calls.some((call) => call.method === 'state'));
      expect(more.disabled).toBe(true);
      expect(text()).not.toContain('正在移除');
      expect(notices()).toHaveLength(0);
      expect(f.input()).toBe(editor);
      expect(promptValue(editor)).toBe('保留草稿 雪🙂');
      await f.refreshFacts();
      expect(text()).not.toContain('正在移除');
      expect(notices()).toHaveLength(0);
      expect(f.calls.filter((call) => call.method === 'workspace.remove')).toHaveLength(1);

      await f.finishWorkspaceRemoval('unknown');
      const resultTrigger = () =>
        f.host.querySelector<HTMLButtonElement>('.nav-label [aria-label="查询项目移除结果"]');
      await f.until(() => !!resultTrigger());
      expect(notices()).toHaveLength(0);
      expect(f.host.querySelector('main')?.textContent).not.toContain('移除结果待确认');
      expect(f.host.querySelectorAll('.native-toast')).toHaveLength(1);
      expect(f.host.querySelector('.native-toast')?.textContent).toContain('移除结果待确认');
      expect(f.input()).toBe(editor);
      expect(promptValue(editor)).toBe('保留草稿 雪🙂');
      expect(f.calls.filter((call) => call.method === 'workspace.removal.lookup')).toHaveLength(0);
      await act(async () => {
        resultTrigger()!.focus();
        resultTrigger()!.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await f.click('查看 Workspace 的移除结果');
      await f.until(() => !resultTrigger());
      expect(f.host.querySelector('.native-toast')).toBeNull();
      expect(f.calls.filter((call) => call.method === 'workspace.remove')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'workspace.removal.lookup')).toEqual([
        { method: 'workspace.removal.lookup', generation: 1, commandId: 'remove-workspace' },
      ]);
      await f.until(() => f.host.querySelectorAll('.workspace-group').length === 1);
    } finally {
      await f.close();
    }
  });
}
