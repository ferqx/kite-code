import { expect, test } from 'bun:test';
import type { Execution, Interaction, Message, Run } from '@kite-ai/client';
import { act } from 'react';
import type {
  NativeBridge,
  NativeModelSettingsSubmission,
  NativeRequest,
  NativeResult,
  NativeState,
} from '../../../src/native-bridge';
import { promptValue } from '../../native-page-dom.fixture';
import { fixture as sessionFixture } from '../native-session-shell-dom.fixture';
import { chatRunConfiguration, fixture, NativeDesktop } from './fixture';

export function registerSettingsTests() {
  test('opening settings keeps verified usage and allows switching conversations without closing settings', async () => {
    const f = sessionFixture({ active: false, contextUsage: true });
    const usage = () => f.query('.composer-context-usage')?.getAttribute('aria-label');
    const reads = () =>
      f.requests.filter((request) => request.method === 'toolMessages.contextUsage').length;
    try {
      await f.render();
      await f.until(() => usage() === '上下文占用约 2.1%');
      const breakdown = () => f.query('.summary-context-tokens')?.textContent;
      const original = breakdown();
      expect(original).toContain('会话消息500');
      const before = reads();
      const ring = f.query('.composer-context-usage');
      await act(async () => f.query<HTMLButtonElement>('[aria-label="打开设置"]').click());
      const dialog = document.querySelector('.desktop-settings-dialog');
      expect(dialog).not.toBeNull();
      expect(f.query('.composer-context-usage')).toBe(ring);
      expect(usage()).toBe('上下文占用约 2.1%');
      expect(breakdown()).toBe(original);
      expect(reads()).toBe(before);
      await f.click('b');
      await f.ready('b');
      await f.until(() => usage() === '上下文占用约 4.4%');
      expect(dialog?.isConnected).toBe(true);
      expect(breakdown()).toContain('会话消息6.6K');
      const afterSwitch = reads();
      await act(async () =>
        dialog!.querySelector<HTMLButtonElement>('[aria-label="关闭设置"]')!.click(),
      );
      expect(dialog?.isConnected).toBe(false);
      expect(usage()).toBe('上下文占用约 4.4%');
      expect(reads()).toBe(afterSwitch);
    } finally {
      await f.close();
    }
  });

  test('desktop update stays beside settings through download, retry and confirmation', async () => {
    const f = fixture();
    let notify!: (state: import('../../../src/desktop-update-bridge').UpdateState) => void;
    let clicks = 0;
    Object.assign(f.dom.window.kiteNative!, {
      watchUpdate(listener: typeof notify) {
        notify = listener;
        return () => {};
      },
      async updateKite() {
        clicks++;
      },
    });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('keep draft', '当前会话私有草稿');
      const footer = f.host.querySelector('.sidebar-settings-footer')!;
      expect(footer.children.length).toBe(1);
      const version = '1.2.3';
      await act(async () => notify({ phase: 'available', version }));
      const button = footer.lastElementChild as HTMLButtonElement;
      const arc = () => button.querySelector('.update-arc')?.getAttribute('stroke-dashoffset');
      const panel = () => f.dom.window.document.querySelector<HTMLElement>('.desktop-update-panel');
      expect(button.textContent).toBe('');
      expect(button.getAttribute('aria-label')).toBe('更新至 v1.2.3');
      expect(panel()).toBeNull();
      await act(async () => button.click());
      expect(clicks).toBe(1);
      expect(panel()).toBeNull();
      await act(async () => button.focus());
      expect(panel()?.querySelector('.update-heading')?.textContent).toBe('更新至 v1.2.3');
      expect(panel()?.querySelector('.update-status')).toBeNull();
      expect(panel()?.textContent).not.toContain('会话');
      expect(button.hasAttribute('aria-description')).toBe(false);
      expect(panel()?.querySelector('button')).toBeNull();
      expect(clicks).toBe(1);
      await act(async () =>
        notify({ phase: 'downloading', version, bytes: 42000000, total: 100000000 }),
      );
      expect(arc()).toBe('79');
      expect(button.getAttribute('aria-description')).toBe('正在下载 · 总进度 21%');
      expect(panel()?.querySelector('progress')?.value).toBe(21);
      expect(panel()?.querySelector('.update-amount')?.textContent).toBe('总进度 21%');
      expect(panel()?.textContent).toContain('42.0 MB / 100.0 MB');
      const track = panel()?.querySelector('progress');
      await act(async () => notify({ phase: 'downloading', version, bytes: 100, total: 100 }));
      expect(track?.value).toBe(50);
      expect(arc()).toBe('50');
      await act(async () => notify({ phase: 'verifying', version, bytes: 0, total: 100 }));
      expect(panel()?.querySelector('progress')).toBe(track);
      expect(track?.value).toBe(50);
      expect(arc()).toBe('50');
      await act(async () => button.blur());
      expect(panel()).toBeNull();
      await act(async () => notify({ phase: 'verifying', version, bytes: 72, total: 100 }));
      expect(arc()).toBe('14');
      expect(button.getAttribute('aria-description')).toContain('86%');
      expect(panel()).toBeNull();
      await act(async () => button.focus());
      expect(panel()?.querySelector('progress')?.value).toBe(86);
      expect(panel()?.textContent).toContain('正在校验安装包');
      await act(async () => button.click());
      expect(clicks).toBe(1);
      for (const phase of ['failed', 'ready'] as const) {
        await act(async () => notify({ phase, version }));
        expect(arc()).toBeUndefined();
        expect(button.textContent).toBe('');
        expect(button.querySelector('svg path')).not.toBeNull();
        await act(async () => button.click());
      }
      expect(clicks).toBe(3);
      await act(async () => notify({ phase: 'opening', version, bytes: 55, total: 100 }));
      await act(async () => button.blur());
      await act(async () => button.focus());
      expect(panel()?.querySelector('progress')?.value).toBe(55);
      expect(arc()).toBe('45');
      expect(panel()?.textContent).toContain('正在准备安装');
      await act(async () => notify({ phase: 'preparing', version }));
      expect(button.dataset.progress).toBe('waiting');
      expect(button.getAttribute('aria-description')).not.toContain('%');
      expect(panel()?.textContent).toContain('正在准备安装');
      expect(panel()?.querySelector('progress')?.hasAttribute('value')).toBe(false);
      await act(async () => notify({ phase: 'quitting', version }));
      expect(button.dataset.progress).toBe('waiting');
      expect(button.getAttribute('aria-description')).not.toContain('%');
      expect(panel()?.textContent).toContain('正在退出 Kite');
      expect(panel()?.querySelector('progress')?.hasAttribute('value')).toBe(false);
      expect(panel()?.textContent).not.toContain('%');
      expect(panel()?.querySelector('button')).toBeNull();
      await act(async () => button.click());
      expect(clicks).toBe(3);
      expect(promptValue(f.input('当前会话私有草稿')!)).toBe('keep draft');
      await act(async () => notify({ phase: 'idle' }));
      expect(footer.children.length).toBe(1);
    } finally {
      await f.close();
    }
  });
  test('a late applied model enable after settings dismissal invalidates the real root picker without losing the draft', async () => {
    const f = fixture();
    const receipt: NativeModelSettingsSubmission = {
      kind: 'settings.models.submission',
      storeId: 'store',
      commandId: 'late-enable',
      observationId: 1,
      scope: 'user',
      phase: 'applied',
      operation: { kind: 'enabled', modelId: 'fresh', enabled: true },
    };
    const fresh = {
      id: 'fresh',
      provider: 'compatible',
      model: 'Fresh model',
      enabled: true,
      configured: true,
      diagnostics: [],
    };
    const reads = () => f.calls.filter((call) => call.method === 'input.models.read').length;
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('keep unsent', '当前会话私有草稿');
      await f.click('打开设置');
      await f.click('关闭设置');
      await f.until(() => !f.host.querySelector('.desktop-settings-dialog'));
      const before = reads();
      await f.publishModelSettings([receipt], [fresh]);
      await f.until(() => reads() > before);
      const after = reads();
      await f.publishModelSettings([receipt], [fresh]);
      expect(reads()).toBe(after);
      await f.until(() => !f.host.querySelector('[data-model-trigger]')?.hasAttribute('disabled'));
      await act(async () =>
        f.host.querySelector<HTMLButtonElement>('[data-model-trigger]')!.click(),
      );
      await f.until(() => !!f.host.querySelector('[aria-label="选择模型 fresh"]'));
      await act(async () =>
        f.host.querySelector<HTMLButtonElement>('[aria-label="选择模型 fresh"]')!.click(),
      );
      expect(f.host.querySelector('[data-model-trigger]')?.getAttribute('aria-label')).toContain(
        'Fresh model',
      );
      expect(promptValue(f.input('当前会话私有草稿')!)).toBe('keep unsent');
    } finally {
      await f.close();
    }
  });
  test('changing language retains the editor, draft and settings navigation', async () => {
    const f = fixture();
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('unsent 雪🙂', '当前会话私有草稿');
      const editor = f.input('当前会话私有草稿')!;
      await f.click('打开设置');
      const picker = f.host.querySelector<HTMLButtonElement>(
        '.kite-language-picker [role="combobox"]',
      )!;
      const selected = () => picker.querySelector('[lang]')?.getAttribute('lang') ?? 'system';
      const error = () =>
        f.host.querySelector('.kite-language-picker [role="alert"]')?.textContent ?? '';
      const choose = async (locale: string) => {
        await act(async () => picker.click());
        const options = [...f.host.querySelectorAll<HTMLElement>('[role="option"]')];
        const option =
          locale === 'system'
            ? options[0]
            : options.find((o) => o.querySelector('[lang]')?.getAttribute('lang') === locale);
        await act(async () => option!.click());
      };
      expect(selected()).toBe('system');
      for (const [locale, heading] of [
        ['ja-JP', '一般'],
        ['ko-KR', '일반'],
        ['zh-TW', '一般'],
        ['en-US', 'General'],
        ['zh-CN', '常规'],
        ['system', '常规'],
      ] as const) {
        await choose(locale);
        expect(f.host.querySelector('.native-settings-page-title')?.textContent).toBe(heading);
        expect(f.dom.window.document.documentElement.lang).toBe(
          locale === 'system' ? 'zh-CN' : locale,
        );
        expect(f.dom.window.localStorage.getItem('kite.ui.language')).toBe(locale);
        expect(f.host.querySelector('.kite-language-picker [role="combobox"]')).toBe(picker);
        expect(editor.isConnected).toBe(true);
        expect(promptValue(editor)).toBe('unsent 雪🙂');
      }
      const host = f.dom.window;
      for (const [device, expected] of [
        ['zh-HK', 'zh-TW'],
        ['zh-Hans', 'zh-CN'],
        ['fr-FR', 'en-US'],
      ] as const) {
        await act(() => {
          Object.defineProperty(host.navigator, 'language', { configurable: true, value: device });
          host.dispatchEvent(new host.Event('languagechange'));
        });
        expect(host.document.documentElement.lang).toBe(expected);
        expect(selected()).toBe('system');
      }
      const save = host.Storage.prototype.setItem;
      const chooseKorean = () => choose('ko-KR');
      let complete!: (ok: boolean | 'unknown') => void;
      Object.defineProperty(host, 'kiteSaveLanguage', {
        configurable: true,
        value: () =>
          new Promise<boolean | 'unknown'>((resolve) => {
            complete = resolve;
          }),
      });
      await chooseKorean();
      expect(picker.disabled).toBe(true);
      expect(selected()).toBe('system');
      expect(host.localStorage.getItem('kite.ui.language')).toBe('system');
      await act(async () => complete(false));
      expect(picker.disabled).toBe(false);
      expect(error()).toBe('Could not save language');
      expect(host.document.documentElement.lang).toBe('en-US');
      await chooseKorean();
      await act(async () => complete('unknown'));
      expect(error()).toContain('Language save unconfirmed');
      expect(selected()).toBe('system');
      await chooseKorean();
      await act(async () => {
        host.localStorage.setItem('kite.ui.language', 'ko-KR');
        host.dispatchEvent(new host.Event('kite:languagechange'));
        complete(true);
      });
      expect(selected()).toBe('ko-KR');
      expect(error()).toBe('');
      Reflect.deleteProperty(host, 'kiteSaveLanguage');
      await choose('system');
      try {
        host.Storage.prototype.setItem = () => {
          throw new Error('storage unavailable');
        };
        await chooseKorean();
        expect(selected()).toBe('system');
        expect(error()).toBe('Could not save language');
        expect(host.document.documentElement.lang).toBe('en-US');
      } finally {
        host.Storage.prototype.setItem = save;
      }
      await chooseKorean();
      expect(error()).toBe('');
      expect(host.document.documentElement.lang).toBe('ko-KR');
      await act(() => {
        host.localStorage.setItem('kite.ui.language', 'ja-JP');
        host.dispatchEvent(new host.StorageEvent('storage', { key: 'kite.ui.language' }));
      });
      expect(selected()).toBe('ja-JP');
      expect(host.document.documentElement.lang).toBe('ja-JP');
      expect(promptValue(editor)).toBe('unsent 雪🙂');
    } finally {
      await f.close();
    }
  });
  test('a missing workspace dims only the project while its original conversation sends and receives', async () => {
    const original: Message = {
      id: 'original-history',
      sessionId: 'a',
      runId: null,
      seq: '1',
      status: 'complete',
      role: 'user',
      content: '已保存且可阅读的原历史',
    };
    const f = fixture(true, false, 'auto', {
      workspaceUnavailable: 'a',
      messages: [original],
    });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    bridge.request = async (input) => {
      const result = await request(input);
      return input.method === 'submit'
        ? { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' }
        : result;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      const project = f.host.querySelector<HTMLButtonElement>('.space-row-muted')!;
      expect(project.textContent).toContain('Workspace');
      expect(project.disabled).toBe(false);
      expect(project.closest('section')?.querySelector('.session-row:disabled')).toBeNull();
      await f.click('Original A');
      await f.until(() => !!f.host.body.textContent?.includes(original.content));
      expect(f.host.querySelector('[aria-label="工作区目录不可用"]')).toBeNull();
      await f.edit('继续这段对话', '当前会话私有草稿');
      const send = () => f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]');
      await f.until(() => send()?.disabled === false);
      await f.click('发送明确的新轮次');
      const submitted = f.calls.find((call) => call.method === 'submit')!;
      expect(submitted).toMatchObject({
        sessionId: 'a',
        intent: { kind: 'run.start', content: '继续这段对话' },
      });
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
      const run = {
        id: 'new-run',
        configuration: chatRunConfiguration(),
        sessionId: 'a',
        originStoreId: 'store',
        originCommandId: submitted.intent.commandId,
        status: 'completed',
        isActive: false,
        createdAt: 1,
        finishedAt: 2,
        reason: null,
      } as Run;
      const saved = {
        ...original,
        id: 'saved-input',
        runId: run.id,
        seq: '2',
        content: '继续这段对话',
        sourceIds: [run.originCommandId],
      };
      const reply: Message = {
        ...original,
        id: 'new-reply',
        runId: run.id,
        seq: '3',
        role: 'assistant',
        content: '原会话的新回复',
      };
      await f.publishMessages([original, saved, reply], [run]);
      await f.until(() => !!f.host.body.textContent?.includes(reply.content));
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(2);
      expect(f.host.querySelector('.delivery-status')).toBeNull();
      f.holdSelection();
      await f.click('Other B');
      expect(f.host.querySelector('.space-row-muted')).toBe(project);
      await f.releaseSelection();
      await f.click('Original A');
      await f.until(() => !!f.host.body.textContent?.includes(reply.content));
      expect(f.host.querySelector('[aria-label="工作区目录不可用"]')).toBeNull();
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
      expect(
        f.calls.some((call) => ['permission.mode', 'permission.trust'].includes(call.method)),
      ).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('a missing workspace retains composer permission changes and manual compression', async () => {
    const f = fixture(true, false, 'full', { workspaceUnavailable: true, canReadContext: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request.bind(bridge);
    bridge.request = async (input) => {
      const value = await request(input);
      if (input.method !== 'context.compressCurrent') return value;
      return {
        id: input.commandId!,
        kind: 'context.compress',
        sessionId: input.sessionId,
        originStoreId: 'store',
        status: 'applied',
        receipt: null,
      } as NativeResult;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      const permission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
      expect(permission.disabled).toBe(false);
      await act(async () => {
        permission.focus();
        permission.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await act(async () =>
        f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[1]!.click(),
      );
      await f.until(() => permission.getAttribute('aria-label') === '权限：自动审批');
      expect(f.calls.find((call) => call.method === 'permission.mode')).toMatchObject({
        observationId: 1,
        mode: 'auto',
      });
      expect(f.calls.some((call) => call.method === 'permission.trust')).toBe(false);
      await f.edit('/compact', '当前会话私有草稿');
      await f.click('压缩当前会话上下文');
      expect(f.calls.find((call) => call.method === 'context.compressCurrent')).toMatchObject({
        sessionId: 'a',
        viewSelection: 1,
      });
      expect(f.calls.some((call) => call.method === 'submit')).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('a pending question in a missing workspace accepts an answer and retains the original Run stop action', async () => {
    const run = {
      id: 'waiting-run',
      configuration: chatRunConfiguration(),
      sessionId: 'a',
      originStoreId: 'store',
      originCommandId: 'original-waiting-command',
      status: 'waiting_interaction',
      isActive: true,
      createdAt: 1,
      finishedAt: null,
      reason: null,
    } as Run;
    const interaction = {
      id: 'original-question',
      originStoreId: 'store',
      sessionId: 'a',
      presentationSessionId: 'a',
      ancestry: ['a'],
      runId: run.id,
      executionId: 'waiting-tool',
      attempt: 1,
      kind: 'question',
      definitionId: 'ask_user',
      definitionVersion: '1',
      inputDigest: 'digest',
      policyRevision: 'policy',
      requiredRefs: [],
      request: {
        schema: {
          oneOf: [
            {
              type: 'object',
              additionalProperties: false,
              required: ['q1'],
              properties: {
                q1: {
                  title: '原问题等待回答',
                  type: 'object',
                  properties: { text: { type: 'string', minLength: 1 } },
                  required: ['text'],
                  additionalProperties: false,
                },
              },
            },
            { const: null, title: '取消回答' },
          ],
        },
      },
      answer: null,
      revision: '1',
      acceptedDecisionRevision: null,
      state: 'pending',
    } as Interaction;
    const f = fixture(true, false, 'auto', {
      workspaceUnavailable: true,
      runs: [run],
      interactions: [interaction],
      executions: [
        {
          id: 'waiting-tool',
          sessionId: 'a',
          runId: run.id,
          originStoreId: 'store',
          kind: 'tool',
          definitionId: 'ask_user',
          definitionVersion: '1',
          status: 'running',
          result: null,
          resultRevision: '0',
          cancelRequestedAt: null,
        },
      ],
      messages: [
        {
          id: 'before-approval',
          sessionId: 'a',
          runId: run.id,
          sourceIds: [run.originCommandId],
          seq: '1',
          status: 'complete',
          role: 'user',
          content: '原任务等待审批',
        },
      ],
    });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.until(
        () =>
          f.host.querySelector<HTMLButtonElement>('[aria-label="停止任务"]')?.disabled === false,
      );
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved A');
      const action = f.host.querySelector('.composer-actions button');
      expect(action?.getAttribute('aria-label')).toBe('停止任务');
      expect(f.host.querySelectorAll('[aria-label="停止任务"]')).toHaveLength(1);
      await f.click('取消回答');
      expect(f.calls.find((call) => call.method === 'interaction.answer')).toMatchObject({
        interactionId: interaction.id,
        revision: interaction.revision,
        answer: { kind: 'question', answers: null },
      });
      await f.click('停止任务');
      expect(f.calls.find((call) => call.method === 'caller.prepare')).toMatchObject({
        sessionId: 'a',
        intent: {
          kind: 'command.cancel',
          targetCommandId: run.originCommandId,
          expectedStoreId: 'store',
        },
      });
      expect(f.calls.some((call) => call.method === 'caller.submit')).toBe(true);
      expect(
        f.calls.some((call) =>
          ['submit', 'permission.trust', 'permission.mode'].includes(call.method),
        ),
      ).toBe(false);
    } finally {
      await f.close();
    }
  });

  test.each([
    ['web_fetch', 'builtin.web', true],
    ['web.search', 'builtin.web-search', true],
    ['shell.command', 'builtin.shell', false],
  ] as const)('a recovered %s approval in a missing workspace follows its original scope', async (definitionId, extensionId, canConfirm) => {
    const run = {
      id: 'recovered-run',
      configuration: {
        ...chatRunConfiguration(),
        tools: [{ id: definitionId, version: '1', extensionId }],
      },
      sessionId: 'a',
      originStoreId: 'store',
      originCommandId: 'original-command',
      status: 'waiting_interaction',
      isActive: true,
      createdAt: 1,
      finishedAt: null,
      reason: null,
    } satisfies Run;
    const interaction = {
      id: 'original-approval',
      originStoreId: 'store',
      sessionId: 'a',
      presentationSessionId: 'a',
      ancestry: ['a'],
      runId: run.id,
      executionId: 'waiting-tool',
      attempt: 1,
      kind: 'approval',
      definitionId,
      definitionVersion: '1',
      inputDigest: 'digest',
      policyRevision: 'policy',
      requiredRefs: [],
      request: {
        definitionId,
        definitionVersion: '1',
        input:
          definitionId === 'web_fetch'
            ? { url: 'https://fixture.test' }
            : definitionId === 'web.search'
              ? { query: 'original query' }
              : { command: 'fixture' },
        options: [
          { optionId: 'once', kind: 'once', presentation: { label: '允许一次', details: [] } },
        ],
      },
      answer: null,
      revision: '3',
      acceptedDecisionRevision: null,
      state: 'pending',
    } as Interaction;
    const f = fixture(true, false, 'accept_edits', {
      workspaceUnavailable: true,
      runs: [run],
      interactions: [interaction],
      messages: [
        {
          id: 'before-approval',
          sessionId: 'a',
          runId: run.id,
          sourceIds: [run.originCommandId],
          seq: '1',
          status: 'complete',
          role: 'user',
          content: '原任务等待审批',
        },
      ],
    });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      const approval = () =>
        f.host.querySelector<HTMLButtonElement>('.tool-approval-form button.primary');
      await f.until(() => approval()?.disabled === !canConfirm);
      expect(f.host.querySelector('.tool-approval-form')).not.toBeNull();
      expect(f.calls.filter((call) => call.method === 'interaction.answer')).toEqual([]);
      if (canConfirm) {
        await act(async () => approval()!.click());
        expect(f.calls.filter((call) => call.method === 'interaction.answer')).toMatchObject([
          {
            interactionId: interaction.id,
            revision: interaction.revision,
            answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
          },
        ]);
      }
    } finally {
      await f.close();
    }
  });

  test('Session switches highlight the pending target without reviving the retired row while the chosen conversation is loading', async () => {
    const f = fixture(true);
    const activeRows = () =>
      [...f.host.querySelectorAll('.session-row[aria-current="page"]')].map((row) =>
        row.getAttribute('aria-label'),
      );
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      expect(activeRows()).toEqual(['Original A']);
      for (const entry of [undefined, '新对话', '在 Workspace 中新建对话']) {
        await f.click('Original A');
        expect(activeRows()).toEqual(['Original A']);
        if (entry) {
          await f.click(entry);
          expect(activeRows()).toEqual([]);
        }
        f.holdSelection();
        await f.click('Other B');
        expect(activeRows()).toEqual(['Other B']);
        expect(f.host.querySelector('.session-row.selected')?.getAttribute('aria-label')).toBe(
          'Other B',
        );
        await f.refreshWhileSelecting();
        expect(activeRows()).toEqual(['Other B']);
        await f.releaseSelection();
        expect(activeRows()).toEqual(['Other B']);
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      }
      await f.click('Original A');
      f.holdSelection();
      await f.click('Other B');
      await f.click('Original A');
      expect(activeRows()).toEqual(['Original A']);
      await f.releaseSelection();
      expect(activeRows()).toEqual(['Original A']);
      expect(
        f.calls.some((call) =>
          ['submit', 'conversation.send', 'permission.mode'].includes(call.method),
        ),
      ).toBe(false);
    } finally {
      await f.releaseSelection();
      await f.close();
    }
  });

  for (const withHistory of [true, false]) {
    test(`a first Session selection waits for confirmed ${withHistory ? 'history' : 'empty history'} before showing content or an empty state`, async () => {
      const f = fixture(true, true, 'accept_edits', {
        withoutSelection: true,
        messages: withHistory
          ? [
              {
                id: 'saved-user-message',
                sessionId: 'a',
                runId: 'saved-run',
                seq: '1',
                role: 'user',
                status: 'complete',
                content: 'The original saved conversation',
              },
            ]
          : [],
      });
      const expectLoading = () => {
        expect(f.host.querySelector('.new-conversation-welcome') === null).toBe(true);
        expect(f.host.querySelector('.welcome') === null).toBe(true);
        expect(f.host.querySelector('.conversation-loading') !== null).toBe(true);
        expect(f.host.querySelector('.conversation-viewport')?.getAttribute('aria-busy')).toBe(
          'true',
        );
        expect(f.host.querySelector('.message.user') === null).toBe(true);
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        expect(f.host.querySelector('.new-conversation-welcome')).not.toBeNull();
        f.holdSelection();
        f.holdModels();
        f.holdHistory();
        await f.click('Original A');
        expectLoading();
        await f.refreshWhileSelecting();
        expectLoading();
        await f.releaseSelection();
        expect(f.modelsHeld()).toBe(true);
        expectLoading();
        await f.releaseModels();
        expectLoading();
        await f.releaseHistory();
        expect(f.host.querySelector('.conversation-loading')).toBeNull();
        expect(f.host.querySelector('.new-conversation-welcome')).toBeNull();
        if (withHistory) {
          expect(f.host.querySelector('.welcome')).toBeNull();
          expect(f.host.querySelector('.message.user')?.textContent).toContain(
            'The original saved conversation',
          );
        } else {
          expect(f.host.querySelector('.message.user')).toBeNull();
          expect(f.host.querySelector('.welcome')).not.toBeNull();
        }
        expect(f.calls.filter((call) => call.method === 'select')).toHaveLength(1);
        expect(
          f.calls.some((call) =>
            ['submit', 'conversation.send', 'permission.mode'].includes(call.method),
          ),
        ).toBe(false);
      } finally {
        await f.releaseSelection();
        await f.releaseModels();
        await f.releaseHistory();
        await f.close();
      }
    });
  }

  test('a held cached Session switch restores the target draft and controls together while Main confirmation gates writes', async () => {
    const f = fixture(true);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('A own draft', '当前会话私有草稿');
      await f.click('Other B');
      await f.edit('B own draft', '当前会话私有草稿');
      await f.click('Original A');
      const input = f.input('当前会话私有草稿'),
        model = f.host.querySelector('[data-model-trigger]');
      f.holdSelection();
      await f.click('Other B');
      expect(f.input('当前会话私有草稿') === input).toBe(true);
      expect(promptValue(input)).toBe('B own draft');
      expect(input?.hasAttribute('readonly')).toBe(true);
      expect(f.host.querySelector('.breadcrumb strong')?.textContent).toBe('Other B');
      expect(f.host.querySelector('[data-model-trigger]') === model).toBe(true);
      expect((model as HTMLButtonElement).disabled).toBe(true);
      await f.refreshWhileSelecting();
      expect(f.input('当前会话私有草稿') === input).toBe(true);
      expect(promptValue(input)).toBe('B own draft');
      expect(f.host.querySelector('[data-model-trigger]') === model).toBe(true);
      const send = f.host.querySelector<HTMLButtonElement>(
        'button[aria-label="发送明确的新轮次"]',
      )!;
      expect(send.disabled).toBe(true);
      await act(async () => send.click());
      await f.releaseSelection();
      expect(f.input('当前会话私有草稿')).toBe(input);
      expect(promptValue(input)).toBe('B own draft');
      expect(f.host.querySelector('[data-model-trigger]')).toBe(model);
      expect(
        f.calls.some((call) =>
          ['submit', 'conversation.send', 'permission.mode'].includes(call.method),
        ),
      ).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('settings keep the conversation interactive without restarting history', async () => {
    const f = fixture();
    async function openSettings() {
      await act(() => {
        const trigger = f.host.querySelector<HTMLButtonElement>('button[aria-label="打开设置"]')!;
        trigger.focus();
        trigger.click();
      });
    }
    const historyReads = () => f.calls.filter((call) => call.method === 'messages');
    const conversationReads = () =>
      f.calls.filter((call) =>
        ['attach', 'select', 'messages', 'draft.read'].includes(call.method),
      );
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('unsent settings draft 雪🙂', '当前会话私有草稿');
      const input = f.input('当前会话私有草稿')!;
      const page = f.host.querySelector<HTMLElement>('.client-panels')!;
      const settingsButton = page.querySelector<HTMLButtonElement>(
        'button[aria-label="打开设置"]',
      )!;
      expect(settingsButton.textContent).toBe('设置');
      const settingsFooter = page.querySelector('.sidebar-settings-footer')!;
      expect(settingsFooter.contains(settingsButton)).toBe(true);
      expect(settingsFooter.previousElementSibling?.classList.contains('workspace-directory')).toBe(
        true,
      );
      expect(page.querySelector('.sidebar')?.lastElementChild).toBe(settingsFooter);
      expect(page.querySelector('.sidebar-utilities')).toBeNull();
      expect(settingsButton.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
      const reads = [...conversationReads()];
      const before = historyReads().length;
      await openSettings();
      const dialog = f.host.querySelector<HTMLElement>('.desktop-settings-dialog[role="dialog"]');
      expect(dialog).not.toBeNull();
      const closeButtons = dialog!.querySelectorAll<HTMLButtonElement>(
        'button[aria-label="关闭设置"]',
      );
      expect(closeButtons).toHaveLength(1);
      const closeSettings = closeButtons[0]!;
      expect(closeSettings.disabled).toBe(false);
      expect(closeSettings.tabIndex).toBe(0);
      const navigation = dialog!.querySelector('.native-settings-rail nav')!;
      const navigationButtons = [...navigation.querySelectorAll('button')];
      expect(navigationButtons.map((button) => button.textContent)).toEqual([
        '常规',
        '外观',
        '归档',
        '存储',
        '工具与能力',
        '执行环境',
        '工作树',
        '模型提供商',
        '网络与安全',
      ]);
      for (const button of navigationButtons) {
        expect(button.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1);
        expect(button.querySelector('svg[tabindex]')).toBeNull();
      }
      expect(page.style.opacity).toBe('');
      expect(page.style.pointerEvents).toBe('');
      expect(page.hasAttribute('inert')).toBe(false);
      expect(f.host.querySelector('.native-settings-backdrop')).toBeNull();
      expect(page.closest('[aria-hidden="true"],[inert]')).toBeNull();
      await act(async () => input.focus());
      expect(f.host.activeElement).toBe(input);
      expect(f.host.querySelector('.desktop-settings-dialog')).toBe(dialog);
      expect(f.input('当前会话私有草稿')).toBe(input);
      expect(promptValue(input)).toBe('unsent settings draft 雪🙂');
      const modelReads = f.calls.filter((call) => call.method === 'settings.models.read').length;
      await f.click('模型提供商');
      expect(f.calls.filter((call) => call.method === 'settings.models.read')).toHaveLength(
        modelReads + 1,
      );
      expect(f.host.querySelector('.settings-model-current')).toBeNull();
      expect(f.host.querySelector('[aria-label="刷新提供商与模型配置"]')).toBeNull();
      expect(f.host.querySelector('[aria-label="重新读取提供商与模型配置"]')).toBeNull();
      expect(
        f.host.querySelectorAll(
          '[aria-label="默认模型"], [aria-label="选择默认模型"], [aria-label="搜索默认模型"], [aria-label^="设为默认 "]',
        ),
      ).toHaveLength(0);
      expect(f.host.querySelectorAll('[aria-label="提供商列表"]')).toHaveLength(1);
      expect(f.host.querySelectorAll('[role="switch"][aria-label^="启用模型 "]')).toHaveLength(0);
      await act(async () =>
        f.host.querySelector<HTMLButtonElement>('[aria-label="管理 其他模型 的模型"]')!.focus(),
      );
      await f.click('管理 其他模型 的模型');
      expect(
        f.host
          .querySelector<HTMLInputElement>('[role="switch"][aria-label="启用模型 model"]')
          ?.getAttribute('aria-checked') === 'true',
      ).toBe(true);
      const managerTrigger = f.host.querySelector<HTMLButtonElement>(
        '[aria-label="管理 其他模型 的模型"]',
      )!;
      const manager = f.host.querySelector<HTMLElement>('aside[aria-label="其他模型 的模型管理"]')!;
      expect(manager).not.toBeNull();
      expect(manager.closest('.desktop-settings')).not.toBeNull();
      const search = manager.querySelector('.model-filter-trigger');
      expect(search).not.toBeNull();
      expect(f.host.activeElement === search).toBe(true);
      expect(f.host.querySelector('.settings-content')!.contains(manager)).toBe(false);
      await act(async () => {
        manager.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(f.host.querySelector('[aria-label="其他模型 的模型管理"]')).toBeNull();
      expect(f.host.querySelector('.desktop-settings-dialog')).not.toBeNull();
      expect(f.host.activeElement === managerTrigger).toBe(true);
      await f.click('管理 其他模型 的模型');
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const outside = f.host.querySelector<HTMLElement>('.native-settings-rail')!;
        outside.dispatchEvent(
          new f.dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0 }),
        );
        outside.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(f.host.querySelector('[aria-label="其他模型 的模型管理"]')).not.toBeNull();
      await act(async () =>
        f.host.querySelector<HTMLButtonElement>('.native-settings-back')!.click(),
      );
      expect(f.host.querySelector('[aria-label="其他模型 的模型管理"]')).toBeNull();
      expect(f.host.querySelector('.desktop-settings-dialog')).toBe(dialog);
      expect(conversationReads()).toEqual(reads);
      expect(historyReads()).toHaveLength(before);
      await act(async () => closeSettings.focus());
      expect(f.host.activeElement).toBe(closeSettings);
      await act(async () => closeSettings.click());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(f.host.querySelector('.desktop-settings-dialog')).toBeNull();
      expect(f.host.activeElement).toBe(settingsButton);
      expect(f.host.querySelector('.client-panels')).toBe(page);
      expect(page.style.opacity).toBe('');
      expect(page.style.pointerEvents).toBe('');
      expect(page.hasAttribute('inert')).toBe(false);
      expect(page.hasAttribute('aria-hidden')).toBe(false);
      expect(f.input('当前会话私有草稿')).toBe(input);
      expect(promptValue(input)).toBe('unsent settings draft 雪🙂');
      expect(f.selected()).toBe('a');
      expect(conversationReads()).toEqual(reads);
      expect(historyReads()).toHaveLength(before);
      await openSettings();
      await f.click('模型提供商');
      expect(f.calls.filter((call) => call.method === 'settings.models.read')).toHaveLength(
        modelReads + 2,
      );
      expect(f.host.querySelector('.settings-model-current')).toBeNull();
      expect(f.host.querySelector('[aria-label="刷新提供商与模型配置"]')).toBeNull();
      expect(f.host.querySelector('[aria-label="重新读取提供商与模型配置"]')).toBeNull();
      expect(
        f.host.querySelectorAll(
          '[aria-label="默认模型"], [aria-label="选择默认模型"], [aria-label="搜索默认模型"], [aria-label^="设为默认 "]',
        ),
      ).toHaveLength(0);
      expect(f.host.querySelectorAll('[aria-label="提供商列表"]')).toHaveLength(1);
      await act(async () => {
        f.host.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
      });
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(f.host.querySelector('.desktop-settings-dialog')).toBeNull();
      expect(f.host.activeElement).toBe(settingsButton);
      expect(f.input('当前会话私有草稿')).toBe(input);
      expect(promptValue(input)).toBe('unsent settings draft 雪🙂');
      expect(conversationReads()).toEqual(reads);
      expect(historyReads()).toHaveLength(before);
      expect(f.calls.some((call) => call.method === 'conversation.send')).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('provider configuration replaces the list and asks before discarding a changed editor', async () => {
    const f = fixture();
    const pressEscape = async () => {
      await act(async () => {
        f.host.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('provider settings draft', '当前会话私有草稿');
      const input = f.input('当前会话私有草稿');
      await f.click('打开设置');
      await f.click('模型提供商');
      await f.click('新增提供商');
      const shell = f.host.querySelector('.desktop-settings')!;
      const main = shell.querySelector('.settings-content')!;
      const rail = shell.querySelector('.settings-editor-panel')!;
      expect(rail.parentElement).toBe(main.parentElement);
      expect(main.parentElement?.classList.contains('native-settings-workspace')).toBe(true);
      expect(rail).toBe(main.parentElement!.lastElementChild!);
      const editor = rail.querySelector('.right-sidebar .right-sidebar-editor')!;
      const body = editor.querySelector('.right-sidebar-editor-body')!;
      const form = body.querySelector<HTMLFormElement>('form.provider-create-fields')!;
      const save = editor.querySelector<HTMLButtonElement>(
        '.right-sidebar-editor-footer button[aria-label="保存提供商配置"]',
      )!;
      expect(form).not.toBeNull();
      expect(save.type).toBe('submit');
      expect(save.form).toBe(form);
      expect(body.querySelector('button[aria-label="更新模型列表"]')).not.toBeNull();
      expect(form.querySelector('.connection-models-toolbar')).toBeNull();
      expect(main.querySelector('form')).toBeNull();
      expect(main.querySelectorAll('.provider-instance')).toHaveLength(0);
      expect(f.host.activeElement?.getAttribute('aria-label')).toBe('服务商预设');
      const preset = form.querySelector<HTMLButtonElement>('[aria-label="服务商预设"]')!;
      expect(preset.getAttribute('role')).toBe('combobox');
      expect(preset.dataset.slot).toBe('select-trigger');
      expect(preset.textContent).toBe('OpenAI');
      await act(async () =>
        preset.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
        ),
      );
      expect(f.host.querySelector('[role="listbox"]')).not.toBeNull();
      await pressEscape();
      expect(f.host.querySelector('[role="listbox"]')).toBeNull();
      expect(rail.querySelector('form')).not.toBeNull();
      expect(f.host.querySelector('.desktop-settings-dialog')).not.toBeNull();
      expect(f.host.activeElement).toBe(preset);
      expect(rail.querySelectorAll('.provider-preset')).toHaveLength(0);
      expect(rail.textContent).not.toContain('更换预设');
      expect(rail.textContent).not.toContain('提供商提交结果');
      const editSecret = async (value: string) =>
        act(async () => {
          const secret = rail.querySelector<HTMLInputElement>('[aria-label="API key"]')!;
          Object.getOwnPropertyDescriptor(
            f.dom.window.HTMLInputElement.prototype,
            'value',
          )!.set!.call(secret, value);
          secret.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
        });
      await editSecret('escape-only-secret');
      const origin = [...main.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.textContent === '新增提供商',
      )!;
      await pressEscape();
      expect(rail.querySelector('form') !== null).toBe(true);
      expect(f.host.querySelector('.native-settings-discard') !== null).toBe(true);
      await f.click('继续编辑');
      expect(rail.querySelector<HTMLInputElement>('[aria-label="API key"]')!.value).toBe(
        'escape-only-secret',
      );
      await pressEscape();
      await f.click('放弃更改');
      expect(rail.querySelector('form')).toBeNull();
      expect(f.host.querySelector('.desktop-settings-dialog')).not.toBeNull();
      expect(f.host.activeElement === origin).toBe(true);
      await f.click('新增提供商');
      expect(rail.querySelector<HTMLInputElement>('[aria-label="API key"]')!.value).toBe('');
      await editSecret('navigation-only-secret');
      await f.click('常规');
      await f.click('放弃更改');
      expect(rail.querySelector('form')).toBeNull();
      await f.click('模型提供商');
      expect(rail.querySelector('form')).toBeNull();
      await f.click('新增提供商');
      expect(rail.querySelector<HTMLInputElement>('[aria-label="API key"]')!.value).toBe('');
      await editSecret('return-only-secret');
      await f.click('关闭设置');
      expect(f.host.querySelector('.native-settings-discard')).toBeNull();
      expect(f.host.querySelector('.desktop-settings-dialog')).toBeNull();
      expect(f.host.querySelector('.settings-editor-panel')).toBeNull();
      expect(f.input('当前会话私有草稿')).toBe(input);
      expect(promptValue(input)).toBe('provider settings draft');
      expect(
        f.calls.some(
          (call) =>
            call.method === 'settings.providers.save' || call.method === 'conversation.send',
        ),
      ).toBe(false);
      expect(
        f.calls.filter((call) => call.method === 'settings.providers.close').length,
      ).toBeGreaterThanOrEqual(3);
    } finally {
      await f.close();
    }
  });

  test('original current-Session permission menu uses the observed command, preserves drafts and scopes Full confirmation', async () => {
    const f = fixture(true, false);
    const confirmations: {
      request: import('../../../src/native-bridge').NativeFullPermissionConfirmationRequest;
      resolve(value: boolean): void;
    }[] = [];
    const cancelledConfirmations: string[] = [];
    Object.assign(f.dom.window.kiteNative!, {
      confirmFullPermission(
        request: import('../../../src/native-bridge').NativeFullPermissionConfirmationRequest,
      ) {
        return new Promise<boolean>((resolve) => confirmations.push({ request, resolve }));
      },
      cancelFullPermissionConfirmation(requestId: string) {
        cancelledConfirmations.push(requestId);
      },
    });
    const permission = () => f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
    const mutations = () => f.calls.filter((call) => call.method === 'permission.mode');
    async function choose(index: number) {
      await act(async () => {
        permission().focus();
        permission().dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await act(async () => {
        const item = f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[index]!;
        expect(item).toBeDefined();
        const mouseDown = new f.dom.window.MouseEvent('mousedown', {
          bubbles: true,
          cancelable: true,
        });
        item.dispatchEvent(mouseDown);
        expect(mouseDown.defaultPrevented).toBe(false);
        item.click();
      });
    }
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      expect(f.host.querySelector('.connection')).toBeNull();
      expect(f.host.querySelector('input[aria-label="先审核计划"]')).toBeNull();
      expect(f.host.body.textContent).not.toContain('会话工具');
      const ordinaryCalls = [...f.calls];
      await act(async () => f.root.render(<NativeDesktop testDiagnostics />));
      expect(f.host.querySelector('input[aria-label="先审核计划"]')).toBeNull();
      expect(f.calls).toEqual(ordinaryCalls);
      await f.edit('retained current draft 雪🙂', '当前会话私有草稿');
      expect(permission().getAttribute('aria-label')).toBe('权限：工作区内修改');
      expect(permission().disabled).toBe(false);
      expect(mutations()).toHaveLength(0);
      const tools = [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.textContent === '会话工具',
      )!;
      if (tools.getAttribute('aria-expanded') !== 'true') await f.click('会话工具');
      expect(f.host.querySelectorAll('input[name="permission-mode"]')).toHaveLength(0);
      expect(f.host.body.textContent).toContain('模式只读。');
      expect(
        [...f.host.querySelectorAll('button')].some(
          (button) => button.textContent === '信任所显示的范围',
        ),
      ).toBe(true);
      expect(mutations()).toHaveLength(0);
      f.trustWorkspace();
      await f.click('Other B');
      await f.click('Original A');
      expect(permission().disabled).toBe(false);
      expect(f.host.querySelectorAll('input[name="permission-mode"]')).toHaveLength(3);
      await choose(1);
      expect(permission().getAttribute('aria-label')).toBe('权限：自动审批');
      expect(mutations()).toHaveLength(1);
      expect(mutations()[0]).toMatchObject({
        generation: 1,
        observationId: 1,
        mode: 'auto',
        makeDefault: false,
      });
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('retained current draft 雪🙂');
      await choose(2);
      expect(confirmations).toHaveLength(1);
      expect(confirmations[0]!.request.language).toBe('zh');
      expect(f.host.querySelector('.full-permission-dialog')).toBeNull();
      expect(permission().disabled).toBe(true);
      await act(async () => confirmations[0]!.resolve(false));
      expect(mutations()).toHaveLength(1);
      await choose(2);
      const staleConfirmation = confirmations[1]!;
      await f.click('Other B');
      expect(cancelledConfirmations).toContain(staleConfirmation.request.requestId);
      await act(async () => staleConfirmation.resolve(true));
      expect(mutations()).toHaveLength(1);
      expect(permission().getAttribute('aria-label')).toBe('权限：自动审批');
      await choose(2);
      const currentConfirmation = confirmations[2]!;
      expect(currentConfirmation.request.requestId).not.toBe(staleConfirmation.request.requestId);
      expect(f.host.querySelector('.full-permission-dialog')).toBeNull();
      await act(async () => currentConfirmation.resolve(true));
      expect(mutations()).toHaveLength(2);
      expect(mutations()[1]).toMatchObject({ observationId: 2, mode: 'full', makeDefault: false });
      expect(permission().getAttribute('aria-label')).toBe('权限：完全访问');
      await f.click('Original A');
      expect(permission().getAttribute('aria-label')).toBe('权限：自动审批');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('retained current draft 雪🙂');
      expect(
        f.calls.filter((call) =>
          ['submit', 'conversation.send', 'caller.submit'].includes(call.method),
        ),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test.each([
    'confirm',
    'cancel',
    'permission conflict',
  ] as const)('Native Full confirmation survives tool and approval refreshes until %s', async (decision) => {
    const fixtureStoreId = 'store';
    const f = fixture(true, true, 'auto', {
      runs: [
        {
          id: 'active-run',
          configuration: chatRunConfiguration(),
          sessionId: 'a',
          originStoreId: fixtureStoreId,
          originCommandId: 'original-command',
          status: 'running',
          isActive: true,
          createdAt: 1,
          finishedAt: null,
          reason: null,
        } as Run,
      ],
    });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const requests: { id: string; decide: (accepted: boolean) => void }[] = [];
    const cancelled: string[] = [];
    const request = bridge.request.bind(bridge);
    const mutations: Extract<NativeRequest, { method: 'permission.mode' }>[] = [];
    let phase: 'ready' | 'refreshing' | 'tool' | 'approval' = 'ready';
    Object.assign(bridge, {
      confirmFullPermission(
        input: import('../../../src/native-bridge').NativeFullPermissionConfirmationRequest,
      ) {
        return new Promise<boolean>((decide) => requests.push({ id: input.requestId, decide }));
      },
      cancelFullPermissionConfirmation(id: string) {
        cancelled.push(id);
      },
    });
    bridge.request = async (input) => {
      if (input.method === 'permission.mode') {
        mutations.push(input);
        return request({ ...input, observationId: 1 });
      }
      const value = await request(input);
      if (input.method !== 'state' || !value || !('selection' in value) || !value.selection)
        return value;
      if (phase === 'refreshing')
        return {
          ...value,
          selection: {
            ...value.selection,
            viewLoading: true,
            permissionUnavailable: true,
            permissions: undefined,
          },
        };
      if (phase === 'ready') return value;
      const selection = value.selection;
      const execution = {
        id: 'held-tool',
        sessionId: 'a',
        runId: 'active-run',
        originStoreId: fixtureStoreId,
        kind: 'tool',
        definitionId: 'shell',
        definitionVersion: '1',
        status: phase === 'approval' ? 'planned' : 'succeeded',
        result: null,
        resultRevision: '0',
        cancelRequestedAt: null,
      } as Execution;
      const approval = {
        id: 'new-approval',
        originStoreId: fixtureStoreId,
        sessionId: 'a',
        presentationSessionId: 'a',
        ancestry: ['a'],
        runId: 'active-run',
        executionId: execution.id,
        attempt: 1,
        kind: 'approval',
        definitionId: 'shell',
        definitionVersion: '1',
        inputDigest: 'digest',
        policyRevision: 'policy',
        requiredRefs: [],
        request: { command: 'Get-Location' },
        answer: null,
        revision: '1',
        acceptedDecisionRevision: null,
        state: 'pending',
      } as Interaction;
      return {
        ...value,
        selection: {
          ...selection,
          viewGeneration: selection.viewGeneration + (phase === 'tool' ? 1 : 2),
          permissions: selection.permissions && {
            ...selection.permissions,
            observationId: 31,
            mode: {
              ...selection.permissions.mode,
              revision:
                phase === 'approval' && decision === 'permission conflict'
                  ? '1'
                  : selection.permissions.mode.revision,
            },
          },
          runs: selection.runs.map((run) =>
            phase === 'approval' ? { ...run, status: 'waiting_interaction' } : run,
          ),
          executions: [execution],
          interactions: phase === 'approval' ? [approval] : [],
        },
      };
    };
    const permission = () => f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
    async function chooseFull() {
      await act(async () => {
        permission().focus();
        permission().dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await act(async () => {
        f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[2]!.click();
      });
    }
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('retained draft', '当前会话私有草稿');
      await chooseFull();
      expect(requests).toHaveLength(1);
      const beforeUpdate = requests[0]!;
      expect(cancelled).toEqual([]);
      expect(mutations).toHaveLength(0);

      const originalPermission = permission();
      const originalDraft = f.input('当前会话私有草稿');
      for (const next of ['refreshing', 'tool', 'refreshing'] as const) {
        phase = next;
        await f.refreshFacts();
        expect(requests).toEqual([beforeUpdate]);
        expect(cancelled).toEqual([]);
        expect(mutations).toHaveLength(0);
        expect(permission()).toBe(originalPermission);
        expect(f.input('当前会话私有草稿')).toBe(originalDraft);
        expect(permission().getAttribute('aria-busy')).toBe('true');
        expect(permission().getAttribute('aria-label')).toBe('权限：自动审批');
      }

      // The user can make the original decision while Main is still refreshing.
      if (decision !== 'cancel') await act(async () => beforeUpdate.decide(true));
      expect(mutations).toHaveLength(0);
      expect(f.host.querySelector('[aria-label="approval new-approval"]')).toBeNull();
      phase = 'approval';
      await f.refreshFacts();
      if (decision === 'cancel') {
        expect(f.host.querySelectorAll('[aria-label="approval new-approval"]')).toHaveLength(1);
        expect(permission()).toBeNull();
        expect(cancelled).toEqual([]);
        await act(async () => beforeUpdate.decide(false));
      }
      expect(f.host.querySelectorAll('[aria-label="approval new-approval"]')).toHaveLength(1);
      expect(f.host.querySelector('[aria-label="当前会话私有草稿"]')).toBeNull();
      expect(permission()).toBeNull();
      expect(f.host.querySelector('[aria-label="停止任务"]')).toBeNull();
      phase = 'ready';
      await f.refreshFacts();
      await f.until(
        () => permission()?.disabled === false && permission().dataset.readGated !== 'true',
      );
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('retained draft');
      expect(requests).toEqual([beforeUpdate]);
      expect(cancelled).toEqual([]);
      if (decision === 'confirm') {
        expect(mutations).toHaveLength(1);
        expect(mutations[0]).toMatchObject({ observationId: 31, mode: 'full', makeDefault: false });
        expect(permission().getAttribute('aria-label')).toBe('权限：完全访问');
      } else {
        expect(mutations).toHaveLength(0);
        expect(permission().getAttribute('aria-label')).toBe('权限：自动审批');
        if (decision === 'permission conflict') {
          expect(f.host.body.textContent).toContain('权限状态已变化，请按最新模式重新选择。');
        }
        await chooseFull();
        expect(requests).toHaveLength(2);
        expect(requests[1]!.id).not.toBe(beforeUpdate.id);
        await act(async () => requests[1]!.decide(false));
        expect(mutations).toHaveLength(0);
      }
    } finally {
      await f.close();
    }
  });

  test('a held permission change preserves the send icon while genuine input submission shows sending', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let releasePermission!: () => void, releaseInput!: () => void;
    const permissionWait = new Promise<void>((resolve) => {
      releasePermission = resolve;
    });
    const inputWait = new Promise<void>((resolve) => {
      releaseInput = resolve;
    });
    bridge.request = async (input) => {
      const value = await request(input);
      if (input.method === 'permission.mode') await permissionWait;
      if (input.method === 'submit') await inputWait;
      return value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('stable send icon 雪🙂', '当前会话私有草稿');
      const input = f.input('当前会话私有草稿');
      const send = f.host.querySelector<HTMLButtonElement>('.composer-action[type="submit"]')!;
      const icon = () => [...send.querySelectorAll('path')].map((path) => path.getAttribute('d'));
      const initialIcon = icon();
      const edit = f.host.querySelector<HTMLButtonElement>('.space-new-session')!;
      const more = f.host.querySelector<HTMLButtonElement>('.space-more')!;
      expect(send.disabled).toBe(false);
      await act(async () => {
        const trigger = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
        trigger.focus();
        trigger.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await act(async () =>
        f.host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[1]!.click(),
      );
      expect(f.calls.filter((call) => call.method === 'permission.mode')).toHaveLength(1);
      const heldPermission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
      expect(heldPermission.getAttribute('aria-label')).toBe('权限：自动审批，切换中');
      expect(heldPermission.getAttribute('aria-disabled')).toBe('true');
      expect(heldPermission.disabled).toBe(false);
      expect(send.disabled).toBe(true);
      expect(send.getAttribute('aria-busy')).toBeNull();
      expect(icon()).toEqual(initialIcon);
      expect(f.host.querySelector('.space-new-session')).toBe(edit);
      expect(f.host.querySelector('.space-more')).toBe(more);
      expect(edit.disabled).toBe(false);
      expect(more.disabled).toBe(false);
      await act(async () => send.click());
      expect(f.selected()).toBe('a');
      expect(f.calls.some((call) => call.method === 'submit')).toBe(false);
      expect(f.calls.some((call) => call.method === 'workspace.remove')).toBe(false);
      expect(f.input('当前会话私有草稿')).toBe(input);
      expect(promptValue(input)).toBe('stable send icon 雪🙂');
      await act(async () => releasePermission());
      expect(heldPermission.getAttribute('aria-label')).toBe('权限：自动审批');
      expect(heldPermission.disabled).toBe(false);
      expect(send.disabled).toBe(false);
      expect(icon()).toEqual(initialIcon);
      expect(edit.disabled).toBe(false);
      expect(more.disabled).toBe(false);
      await act(async () => send.click());
      expect(send.disabled).toBe(true);
      expect(send.getAttribute('aria-busy')).toBe('true');
      expect(icon()).not.toEqual(initialIcon);
      await act(async () => send.click());
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
      await act(async () => releaseInput());
      expect(send.hasAttribute('aria-busy')).toBe(false);
      expect(icon()).toEqual(initialIcon);
    } finally {
      await act(async () => {
        releasePermission();
        releaseInput();
      });
      await f.close();
    }
  });

  test('ordinary permission mode progress stays in its trigger while unknown and failed results retain recovery', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let rows: NativeState['permissionSubmissions'] = [];
    bridge.request = async (input) => {
      const value = await request(input);
      return input.method === 'state' && value && 'permissionSubmissions' in value
        ? { ...value, permissionSubmissions: rows }
        : value;
    };
    const mode: NativeState['permissionSubmissions'][number] = {
      sessionId: 'a',
      rootSessionId: 'a',
      workspaceId: 'w',
      kind: 'permission.mode',
      phase: 'saved',
      intent: {
        expectedStoreId: 'store',
        commandId: 'original-mode',
        mode: 'auto',
        makeDefault: false,
        ifRevision: '0',
        ifDefaultRevision: '0',
      },
    };
    const notice = () => f.host.querySelector<HTMLElement>('[aria-label="项目授权结果"]');
    const trigger = () => f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('stable permission draft 雪🙂', '当前会话私有草稿');
      const input = f.input('当前会话私有草稿');
      const conversation = f.host.querySelector('.conversation-viewport');
      for (const phase of ['saved', 'submitting', 'applied', 'unknown', 'failed'] as const) {
        rows = [
          {
            ...mode,
            phase,
            ...(phase === 'failed' ? { error: 'permission_fixture_failure' } : {}),
          },
        ];
        await f.refreshFacts();
        expect(notice()).toBeNull();
        const pending = ['saved', 'submitting', 'unknown'].includes(phase);
        expect(trigger().disabled).toBe(false);
        expect(trigger().getAttribute('aria-disabled')).toBe(pending ? 'true' : null);
        expect(trigger().getAttribute('aria-busy')).toBe(pending ? 'true' : null);
        expect(f.input('当前会话私有草稿')).toBe(input);
        expect(promptValue(input)).toBe('stable permission draft 雪🙂');
        expect(f.host.querySelector('.conversation-viewport')).toBe(conversation);
        if (phase === 'unknown') {
          await f.until(() => f.calls.some((call) => call.method === 'lookupPermission'));
          expect(f.host.body.textContent).not.toContain('查询原权限选择');
          expect(f.calls.filter((call) => call.method === 'lookupPermission')).toEqual([
            { method: 'lookupPermission', generation: 1, commandId: 'original-mode' },
          ]);
        }
        if (phase === 'failed') expect(notice()).toBeNull();
      }
      for (const phase of ['saved', 'submitting'] as const) {
        rows = [
          {
            ...mode,
            kind: 'workspace.trust',
            phase,
            intent: {
              expectedStoreId: 'store',
              commandId: 'original-trust',
              trusted: true,
              ifRevision: '0',
              canonicalIdentity: 'a'.repeat(64),
              externalReadScopeDigest: 'b'.repeat(64),
            },
          },
        ];
        await f.refreshFacts();
        expect(notice()).toBeNull();
      }
      for (const foreign of [
        { sessionId: 'b' },
        { intent: { ...mode.intent, expectedStoreId: 'other' } },
      ]) {
        rows = [{ ...mode, phase: 'unknown', ...foreign }];
        await f.refreshFacts();
        expect(notice()).toBeNull();
      }
      expect(
        f.calls.filter((call) =>
          ['permission.mode', 'permission.trust', 'submit', 'conversation.send'].includes(
            call.method,
          ),
        ),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('global preparation selects the default first space while project entries, manual choices and refresh keep their scope', async () => {
    const f = fixture();
    const project = () => f.host.querySelector<HTMLButtonElement>('[aria-label="项目"]')!;
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('新对话');
      expect(project().textContent).toBe('Workspace');
      expect(f.host.querySelector('[aria-label="分支"]')?.textContent).toBe('main');
      await f.edit('keep this preparation');
      await f.click('在 Ordinary directory 中新建对话');
      expect(project().textContent).toBe('Ordinary directory');
      await f.until(() => f.host.activeElement === f.input());
      await f.click('项目');
      await act(async () => {
        const item = [
          ...f.host.querySelectorAll<HTMLElement>('[role="dialog"][aria-label="项目"] button'),
        ].find((element) => element.textContent === 'Workspace');
        expect(item).toBeDefined();
        item!.click();
      });
      expect(project().textContent).toBe('Workspace');
      f.setWorkspaceOrder(['empty', 'w']);
      await f.refreshFacts();
      expect(project().textContent).toBe('Workspace');
      await f.click('Original A');
      await f.click('新对话');
      expect(project().textContent).toBe('Ordinary directory');
      expect(f.host.querySelector('[aria-label="分支"]')).toBeNull();
      expect(promptValue(f.input())).toBe('keep this preparation');
      expect(
        f.calls.filter((call) =>
          ['createSession', 'conversation.send', 'submit'].includes(call.method),
        ),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
}
