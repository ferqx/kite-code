import { expect, test } from 'bun:test';
import type { Message } from '@kite-ai/client';
import { act } from 'react';
import type {
  NativeBridge,
  NativeCallerMetadata,
  NativeConversationResult,
  NativeDraft,
  NativeModelSettingsFacts,
  NativeRequest,
  NativeState,
  NativeWorkspaceRemoval,
} from '../../../src/native-bridge';
import { insertWorktreePreparation } from '../../../src/native-worktree-preparation';
import { nextDesktopPresentation, promptValue } from '../../native-page-dom.fixture';
import { fixture, NativeDesktop } from './fixture';

export function registerWorktreeTests() {
  test('workspace removal storage and rejection notices are temporary and are not repeated by refresh', async () => {
    const f = fixture(false, true, 'auto', { withoutSelection: true });
    const removal: NativeWorkspaceRemoval = {
      kind: 'workspace.removal',
      storeId: 'store',
      workspaceId: 'w',
      label: 'Workspace',
      commandId: 'remove-workspace',
      phase: 'submitting',
    };
    const text = () => f.host.body.textContent ?? '';
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      for (const phase of ['submitting', 'cancelled', 'applied'] as const) {
        await f.publishWorkspaceRemovals([{ ...removal, phase }]);
        expect(text()).not.toContain('正在移除');
        expect(
          f.host.querySelectorAll('main > [role="status"], main > [role="alert"]'),
        ).toHaveLength(0);
      }
      const rejected = { ...removal, phase: 'failed', error: 'permission_denied' } as const;
      await f.publishWorkspaceRemovals([rejected], true);
      await f.until(() => !!f.host.querySelector('.native-toast'));
      expect(text()).not.toContain('当前用户无权移除此项目');
      expect(f.host.querySelector('.native-toast')?.textContent).toContain(
        '暂时无法确认项目移除结果',
      );
      expect(f.host.querySelector('main')?.textContent).not.toContain('暂时无法确认项目移除结果');
      expect(f.host.querySelector('.space-removal-results')).toBeNull();
      await f.click('关闭提示');
      await f.publishWorkspaceRemovals([rejected], true);
      expect(f.host.querySelector('.native-toast')).toBeNull();
      expect(f.calls.some((call) => call.method === 'workspace.remove')).toBe(false);
      const more = f.host.querySelector<HTMLButtonElement>('.workspace-group .space-more')!;
      await act(async () => {
        more.focus();
        more.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
      await f.click('移除 Workspace');
      await f.finishWorkspaceRemoval('failed', 'permission_denied');
      await f.until(() => !!f.host.querySelector('.native-toast'));
      expect(f.host.querySelectorAll('.native-toast')).toHaveLength(1);
      expect(f.host.querySelector('.native-toast')?.textContent).toContain(
        '当前用户无权移除此项目',
      );
      expect(f.host.querySelector('main')?.textContent).not.toContain('当前用户无权移除此项目');
      await f.click('关闭提示');
      await f.publishWorkspaceRemovals([rejected], true);
      expect(f.host.querySelector('.native-toast')).toBeNull();
      expect(f.calls.filter((call) => call.method === 'workspace.remove')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  for (const page of ['session', 'preparation'] as const) {
    test(`a first unselected ${page} ignores the configured default, blocks button and Enter, and sends only its explicit picker choice`, async () => {
      const f = fixture(false, true, 'accept_edits', {
        withoutSelection: page === 'preparation',
        unselectedModel: true,
      });
      const bridge = f.dom.window.kiteNative! as NativeBridge;
      const request = bridge.request;
      bridge.request = async (input) => {
        const result = await request(input);
        if (input.method === 'submit')
          return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
        return result;
      };
      const label = page === 'session' ? '当前会话私有草稿' : '新对话草稿';
      const sendLabel = page === 'session' ? '发送明确的新轮次' : '发送首条消息';
      const mutations = () =>
        f.calls.filter((call) =>
          ['submit', 'conversation.send', 'caller.prepare', 'createSession'].includes(call.method),
        );
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        if (page === 'session') await f.click('Original A');
        await f.edit(`Explicit ${page} choice 雪🙂`, label);
        const input = f.input(label)!;
        const trigger = f.host.querySelector('[data-model-trigger]')!;
        expect(trigger.textContent).toBe('选择模型');
        expect(f.host.querySelector('.model-effort-summary')).toBeNull();
        expect(
          f.host.querySelector<HTMLButtonElement>(`[aria-label="${sendLabel}"]`)!.disabled,
        ).toBe(true);
        await f.click(sendLabel);
        await act(async () => {
          input.focus();
          input.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', {
              key: 'Enter',
              bubbles: true,
              cancelable: true,
            }),
          );
        });
        expect(mutations()).toHaveLength(0);
        expect(f.input(label)).toBe(input);
        expect(promptValue(input)).toBe(`Explicit ${page} choice 雪🙂`);
        expect(f.host.querySelector('[data-model-trigger]')).toBe(trigger);
        await f.chooseModel();
        expect(f.input(label)).toBe(input);
        expect(promptValue(input)).toBe(`Explicit ${page} choice 雪🙂`);
        expect(
          f.host.querySelector<HTMLButtonElement>(`[aria-label="${sendLabel}"]`)!.disabled,
        ).toBe(false);
        if (page === 'session')
          await act(async () => {
            input.focus();
            input.dispatchEvent(
              new f.dom.window.KeyboardEvent('keydown', {
                key: 'Enter',
                bubbles: true,
                cancelable: true,
              }),
            );
          });
        else await f.click(sendLabel);
        const sent = f.calls.filter(
          (call) => call.method === 'submit' || call.method === 'conversation.send',
        );
        expect(sent).toHaveLength(1);
        expect(sent[0]!.intent).toMatchObject({
          kind: 'run.start',
          modelId: 'model',
          content: `Explicit ${page} choice 雪🙂`,
        });
        if (page === 'preparation') await f.resolve('accepted');
      } finally {
        await f.close();
      }
    });
  }

  test('a saved Session route restores ahead of a different configured default and preserves its unsent draft across Session changes', async () => {
    const f = fixture();
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    bridge.request = async (input) => {
      const result = await request(input);
      if (input.method === 'input.models.read' && result && 'models' in result)
        return {
          ...result,

          models: [
            ...result.models,
            { ...result.models[0]!, id: 'other-default', model: 'Different Default' },
          ],
        };
      return result;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      const prompt = f.input('当前会话私有草稿');
      expect(promptValue(prompt)).toBe('saved A');
      expect(f.host.querySelector('[data-model-trigger]')?.getAttribute('aria-label')).toMatch(
        /^模型：Model(?:，|$)/,
      );
      await f.edit('unsent saved-route draft 雪🙂', '当前会话私有草稿');
      await f.click('Other B');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      await f.click('Original A');
      expect(f.input('当前会话私有草稿')).toBe(prompt);
      expect(promptValue(prompt)).toBe('unsent saved-route draft 雪🙂');
      expect(f.host.querySelector('[data-model-trigger]')?.getAttribute('aria-label')).toMatch(
        /^模型：Model(?:，|$)/,
      );
      expect(f.calls.some((call) => ['submit', 'conversation.send'].includes(call.method))).toBe(
        false,
      );
    } finally {
      await f.close();
    }
  });

  test.each([
    false,
    true,
  ])('the complete Native send freezes the exact same-name model and displayed effort (new conversation: %s)', async (fresh) => {
    const f = fixture(true);
    Object.defineProperty(f.dom.window.HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: () => null,
    });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultar'] as const;
    const labels = ['轻度', '中', '高', '极高', 'Max', 'Ultar'];
    const models: NativeModelSettingsFacts['models'] = ['model', 'second', 'global-default'].map(
      (id) => ({
        id,
        provider: 'compatible',
        model: id === 'global-default' ? 'Different Default' : 'Model',
        enabled: true,
        configured: true,
        diagnostics: [],
        reasoningEffort: id === 'second' ? 'medium' : 'low',
        reasoningEffortChoices: [...efforts],
      }),
    );
    bridge.request = async (input) => {
      const result = await request(input);
      if (
        ['input.models.read', 'conversation.models.read'].includes(input.method) &&
        result &&
        'kind' in result &&
        result.kind === 'settings.models'
      )
        return { ...result, models };
      if (input.method === 'submit')
        return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
      return result;
    };
    async function choose(modelId: string) {
      await act(async () => nextDesktopPresentation(f.dom));
      await f.until(() => {
        const trigger = f.host.querySelector<HTMLButtonElement>('[data-model-trigger]');
        return !!trigger && !trigger.disabled && trigger.dataset.readGated !== 'true';
      });
      await act(async () =>
        f.host.querySelector<HTMLButtonElement>('[data-model-trigger]')!.click(),
      );
      await act(async () =>
        f.dom.window.document
          .querySelector<HTMLElement>(`[aria-label="选择模型 ${modelId}"]`)!
          .click(),
      );
    }
    async function closePicker() {
      await act(async () =>
        f.dom.window.document
          .querySelector('[aria-label="模型与思考程度"]')!
          .dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
          ),
      );
    }
    const sends = () =>
      f.calls.filter(
        (call): call is Extract<NativeRequest, { method: 'submit' | 'conversation.send' }> =>
          call.method === 'submit' || call.method === 'conversation.send',
      );
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click(fresh ? '在 Workspace 中新建对话' : 'Original A');
      await choose('second');
      expect(f.dom.window.document.querySelector('.effort-value')?.textContent).toBe(
        fresh ? '中' : '轻度',
      );
      const values = fresh ? [efforts.length - 1] : efforts.map((_effort, index) => index);
      for (const index of values) {
        if (index > 0 && !fresh)
          await act(async () =>
            f.host.querySelector<HTMLButtonElement>('[data-model-trigger]')!.click(),
          );
        await act(async () =>
          f.dom.window.document.querySelector('[role="slider"]')!.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', {
              key: fresh ? 'End' : index === 0 ? 'Home' : 'ArrowRight',
              bubbles: true,
            }),
          ),
        );
        expect(f.dom.window.document.querySelector('.effort-value')?.textContent).toBe(
          labels[index],
        );
        expect(f.host.querySelector('.model-effort-summary')?.textContent).toBe(labels[index]);
        await closePicker();
        await f.edit(`send ${efforts[index]}`, fresh ? '新对话草稿' : '当前会话私有草稿');
        await f.click(fresh ? '发送首条消息' : '发送明确的新轮次');
        expect(sends()).toHaveLength(fresh ? 1 : index + 1);
        expect(sends().at(-1)?.intent).toMatchObject({
          kind: 'run.start',
          modelId: 'second',
          reasoningEffort: efforts[index],
        });
        if (!fresh) expect(sends().at(-1)).toMatchObject({ sessionId: 'a' });
      }
      if (fresh) {
        await f.resolve('accepted');
        await f.until(() => !!f.input('当前会话私有草稿'));
        expect(f.host.querySelector('.model-effort-summary')?.textContent).toBe('Ultar');
      } else {
        await f.click('Other B');
        expect(f.host.querySelector('.model-effort-summary')?.textContent).toBe('轻度');
        await f.edit('separate Session', '当前会话私有草稿');
        await f.click('发送明确的新轮次');
        expect(sends().at(-1)).toMatchObject({ sessionId: 'b', intent: { modelId: 'model' } });
        expect(sends().at(-1)?.intent).toMatchObject({ reasoningEffort: 'low' });
        await f.click('Original A');
        expect(f.host.querySelector('.model-effort-summary')?.textContent).toBe('Ultar');
      }
      if (!fresh) {
        await f.click('新对话');
        await f.until(() => f.host.querySelector('.model-effort-summary')?.textContent === '轻度');
        await f.click('Original A');
      }
      await choose('model');
      expect(f.dom.window.document.querySelector('.effort-value')?.textContent).toBe('Ultar');
      await closePicker();
      await f.edit('new model configuration', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      expect(sends().at(-1)?.intent).toMatchObject({ modelId: 'model', reasoningEffort: 'ultar' });
      await f.click('新对话');
      await f.until(() => f.host.querySelector('.model-effort-summary')?.textContent === 'Ultar');
    } finally {
      await f.close();
    }
  });

  test('the first Native send includes the displayed medium default without touching the effort control', async () => {
    const f = fixture(true);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('send the visible model default');
      await f.chooseModel();
      expect(f.host.querySelector('.model-effort-summary')?.textContent).toBe('中');
      expect(f.host.body.textContent).not.toContain('未指定');
      await f.click('发送首条消息');
      const send = f.calls.find((call) => call.method === 'conversation.send');
      expect(send).toMatchObject({
        method: 'conversation.send',
        intent: { modelId: 'model', reasoningEffort: 'medium' },
      });
      await f.resolve('accepted');
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(f.host.querySelector('.model-effort-summary')?.textContent).toBe('中');
      await f.edit('keep that default on the next send', '当前会话私有草稿');
      await f.click('发送明确的新轮次');
      expect(f.calls.find((call) => call.method === 'submit')).toMatchObject({
        method: 'submit',
        intent: { modelId: 'model', reasoningEffort: 'medium' },
      });
    } finally {
      await f.close();
    }
  });

  test('a failed attachment-only worktree input stays visible when no attachment could be prepared', () => {
    const [user, tool] = insertWorktreePreparation(
      [{ id: 'original-message', role: 'user', text: '', settled: true }],
      [
        {
          commandId: 'first-input',
          sessionId: 'a',
          workspaceId: 'w',
          branch: 'dev',
          status: 'failed',
        },
      ],
      () => 'original-message',
    );
    expect(user).toMatchObject({ id: 'original-message', text: '附件消息', copyText: null });
    expect(tool?.preparationWorktree?.status).toBe('failed');
  });

  test('switching directly between failed worktree sessions in one project restores the selected message', async () => {
    const messages: Message[] = ['a', 'b'].map((sessionId) => ({
      id: `input-${sessionId}`,
      sessionId,
      runId: null,
      seq: '1',
      status: 'complete',
      role: 'user',
      content: `Failed input ${sessionId}`,
      originCommandId: `start-${sessionId}`,
      sourceIds: [`start-${sessionId}`],
    }));
    const f = fixture(true, true, 'accept_edits', { messages, withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    const worktreePreparations = messages.map(({ sessionId }) => {
      const worktree = { branch: 'dev', status: 'failed' } as const;
      const creation = {
        expectedStoreId: 'store',
        commandId: `create-${sessionId}`,
        sessionId,
        workspaceId: 'w',
        title: '',
      };
      return {
        creation,
        worktree,
        workspaceId: creation.workspaceId,
        result: {
          kind: 'conversation',
          stage: 'create',
          phase: 'failed',
          commandId: `start-${sessionId}`,
          worktree,
          creation: { phase: 'created', input: creation },
          code: 'invalid_base_ref',
        } satisfies NativeConversationResult,
      };
    });
    const conversationWorktrees = worktreePreparations.map(({ creation, result, worktree }) => ({
      workspaceId: creation.workspaceId,
      sessionId: creation.sessionId,
      commandId: result.commandId,
      reason: result.code,
      ...(creation.sessionId === 'a' && { failedImages: [{ name: 'original.png' }] }),
      ...worktree,
    }));
    bridge.request = async (input) => {
      const result = await request(input);
      if (
        (input.method === 'attach' || input.method === 'state' || input.method === 'select') &&
        result &&
        'generation' in result
      )
        return { ...result, worktreePreparations, conversationWorktrees };
      return result;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      for (const [label, id] of [
        ['Original A', 'a'],
        ['Other B', 'b'],
        ['Original A', 'a'],
      ] as const) {
        await f.click(label);
        const user = () => f.host.querySelector('.message.user');
        await f.until(
          () =>
            user()?.getAttribute('data-message-id') === `input-${id}` &&
            f.host
              .querySelector('.worktree-preparation')
              ?.textContent?.includes('工作树创建失败') === true,
        );
        expect(user()?.textContent).toContain(`Failed input ${id}`);
        expect(user()?.querySelector('[aria-label="图片预览等待消息保存"]')).toBeNull();
        expect(user()?.textContent?.includes('original.png')).toBe(id === 'a');
        expect(user()?.textContent?.includes('图片未保存')).toBe(id === 'a');
        expect(f.host.querySelector('.worktree-preparation')?.textContent).toContain(
          '工作树创建失败',
        );
      }
    } finally {
      await f.close();
    }
  });

  for (const outcome of ['cancelled', 'failed'] as const)
    test(`new-conversation worktree ${outcome} keeps its history and reconciles the retry draft across navigation`, async () => {
      const f = fixture(true, true, 'accept_edits', {
        withoutSelection: true,
        provisionalFirst: true,
      });
      const bridge = f.dom.window.kiteNative! as NativeBridge;
      const request = bridge.request;
      type Send = Extract<NativeRequest, { method: 'conversation.send' }>;
      let attempt: Send | undefined;
      let retry: Send | undefined;
      let receipt: NativeConversationResult | undefined;
      let previous: NonNullable<NativeState['conversationWorktrees']>[number] | undefined;
      let requestSubmitted = false;
      let liveStderr = '';
      const gitCommands = {
        add: [
          'worktree',
          'add',
          '--no-checkout',
          '--detach',
          '--',
          '/worktrees/dev',
          'a'.repeat(40),
        ],
        checkout: ['reset', '--hard', '--no-recurse-submodules', 'a'.repeat(40)],
      };
      const gitError = 'fatal: invalid reference <missing>\n';
      const successfulGitResults = {
        add: { exitCode: 0, stdout: '', stderr: 'Preparing worktree\n', truncated: false },
        checkout: { exitCode: 0, stdout: 'HEAD is now at aaaaaaa\n', stderr: '', truncated: false },
      };
      const failedGitCommands = {
        ...gitCommands,
        verified: false,
        results: { add: { exitCode: 128, stdout: '', stderr: gitError, truncated: true } },
      };
      let consumedFrom: NativeDraft['consumedFrom'];
      let releaseAcceptedDraftRead: (() => void) | undefined;
      let firstAcceptanceObservation: NativeRequest['method'] | undefined;
      const otherCreation = {
        expectedStoreId: 'store',
        workspaceId: 'w',
        sessionId: 'b',
        commandId: 'other-creation',
        title: '',
      };
      const otherResult: NativeConversationResult = {
        kind: 'conversation',
        commandId: 'other-worktree-input',
        stage: 'create',
        phase: 'failed',
        worktree: { branch: 'dev', status: 'failed' },
        creation: { phase: 'created', input: otherCreation },
        code: 'invalid_base_ref',
      };
      const preparationOptions = () => f.host.querySelector('.new-conversation-context');
      const outcomeLabel = outcome === 'cancelled' ? '已取消创建工作树' : '工作树创建失败';
      const staged = (send: Send): Message => ({
        id: `message-${send.intent.commandId}`,
        sessionId: send.creation.sessionId,
        runId: null,
        seq: '1',
        status: 'complete',
        role: 'user',
        content: send.intent.content,
        originCommandId: send.intent.commandId,
        sourceIds: [send.intent.commandId],
      });
      const publish = async (
        status: NonNullable<NativeConversationResult['worktree']>['status'],
        send = attempt!,
      ) => {
        // Main publishes the confirmed outcome even while Service is still cleaning.
        const visibleStatus = status === 'cleaning' ? outcome : status;
        receipt = {
          kind: 'conversation',
          commandId: send.intent.commandId,
          stage: 'create',
          phase: visibleStatus === 'cancelled' || visibleStatus === 'failed' ? 'failed' : 'sending',
          worktree: { branch: 'dev', status: visibleStatus },
          creation: { phase: 'created', input: send.creation },
          code:
            status === 'failed' || (status === 'cleaning' && outcome === 'failed')
              ? 'invalid_base_ref'
              : undefined,
        };
        await f.refreshFacts();
      };
      bridge.request = async (input) => {
        if (input.method === 'conversation.send') {
          if (!attempt) {
            f.calls.push(input);
            attempt = input;
            receipt = {
              kind: 'conversation',
              commandId: input.intent.commandId,
              phase: 'sending',
              stage: 'create',
              worktree: { branch: 'dev', status: 'creating' },
            };
            return receipt;
          }
          retry = input;
          // Main acknowledges the submission before Git settles. A later watcher
          // observation and lookup carry the recorded first Run receipt.
          void request(input).then((result) => {
            if (result && 'kind' in result && result.kind === 'conversation' && 'stage' in result)
              receipt = { ...result, worktree: { status: 'created', branch: 'dev' } };
          });
          receipt = {
            kind: 'conversation',
            commandId: input.intent.commandId,
            phase: 'sending',
            stage: 'create',
            worktree: { branch: 'dev', status: 'creating' },
          };
          return receipt;
        }
        if (input.method === 'conversation.cancel') {
          f.calls.push(input);
          expect(input.commandId).toBe(attempt!.intent.commandId);
          receipt = { ...receipt!, worktree: { branch: 'dev', status: 'cancelling' } };
          return receipt;
        }
        if (input.method === 'conversation.lookup' && input.commandId === receipt?.commandId)
          return receipt;
        if (input.method === 'conversation.lookup' && input.commandId === otherResult.commandId)
          return otherResult;
        const result = await request(input);
        if (
          input.method === 'draft.read' &&
          input.sessionId === retry?.creation.sessionId &&
          consumedFrom &&
          result &&
          'revision' in result &&
          result.revision === consumedFrom.revision + 1
        ) {
          if (
            outcome === 'failed' &&
            firstAcceptanceObservation === 'select' &&
            !releaseAcceptedDraftRead
          )
            await new Promise<void>((resolve) => {
              releaseAcceptedDraftRead = resolve;
            });
          return { ...result, consumedFrom };
        }
        if (input.method === 'conversation.branch' && result && 'repository' in result)
          return { ...result, worktreeAvailable: result.repository };
        if (
          (input.method === 'attach' || input.method === 'state' || input.method === 'select') &&
          result &&
          'generation' in result
        ) {
          const first = receipt?.commandId === retry?.intent.commandId ? retry : attempt;
          const worktree = receipt?.worktree;
          const preparation = first &&
            worktree &&
            receipt?.input?.command?.status !== 'applied' && {
              result: receipt!,
              creation: first.creation,
              worktree: first.worktree!,
              workspaceId: first.creation.workspaceId,
            };
          const otherPreparation = retry && {
            creation: otherCreation,
            worktree: { branch: 'dev' },
            workspaceId: 'w',
            result: otherResult,
          };
          const caller =
            retry &&
            receipt?.input?.command?.status === 'applied' &&
            ({
              scope: {
                storeId: retry.creation.expectedStoreId,
                sessionId: retry.creation.sessionId,
                workspaceId: retry.creation.workspaceId,
              },
              subjectId: 'local-user',
              target: { kind: 'session', id: retry.creation.sessionId },
              bodyDigest: '0'.repeat(64),
              requestDigest: '0'.repeat(64),
              request: receipt.input.intent,
              phase: 'applied',
              draft: {
                id: retry.creation.sessionId,
                revision: String(retry.preparationRevision),
                textDigest: '0'.repeat(64),
              },
            } satisfies NativeCallerMetadata);
          if (caller) firstAcceptanceObservation ??= input.method;
          return {
            ...result,
            callerSubmissions: caller ? [caller] : [],
            ...(preparation && first && outcome === 'cancelled'
              ? {
                  worktreePreparation: {
                    ...preparation,
                    draft: {
                      storeId: first.creation.expectedStoreId,
                      workspaceId: first.creation.workspaceId,
                      rootSessionId: first.creation.sessionId,
                      revision: first.attachmentSessionId ? first.preparationRevision! : 1,
                      id: first.creation.sessionId,
                      content: first.intent.content,
                    },
                  },
                }
              : {}),
            worktreePreparations: [
              ...(preparation ? [preparation] : []),
              ...(otherPreparation ? [otherPreparation] : []),
            ],
            conversationWorktrees: [
              ...(previous ? [previous] : []),
              ...(otherPreparation
                ? [
                    {
                      ...otherResult.worktree!,
                      commandId: otherResult.commandId,
                      workspaceId: 'w',
                      sessionId: 'b',
                    },
                  ]
                : []),
              ...(first && worktree && first.intent.commandId !== previous?.commandId
                ? [
                    {
                      ...worktree,
                      ...(worktree.status === 'creating' &&
                        requestSubmitted && { requestSubmitted }),
                      ...((worktree.status === 'creating' && requestSubmitted) ||
                      worktree.status === 'created'
                        ? {
                            gitCommands: {
                              ...gitCommands,
                              verified: worktree.status === 'created',
                              ...(worktree.status === 'created' && {
                                results: successfulGitResults,
                              }),
                              ...(worktree.status === 'creating' &&
                                liveStderr && {
                                  results: {
                                    add: {
                                      exitCode: null,
                                      stdout: '',
                                      stderr: liveStderr,
                                      truncated: false,
                                      running: true as const,
                                    },
                                  },
                                }),
                            },
                          }
                        : worktree.status === 'failed'
                          ? { gitCommands: failedGitCommands }
                          : {}),
                      commandId: first.intent.commandId,
                      sessionId: first.creation.sessionId,
                      workspaceId: first.creation.workspaceId,
                      reason: receipt?.code,
                    },
                  ]
                : []),
            ],
          };
        }
        return result;
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.chooseModel();
        await f.edit('Original worktree input');
        expect(preparationOptions()).not.toBeNull();
        await f.click('更多设置');
        const toggle = f.host.querySelector<HTMLButtonElement>(
          '[role="switch"][aria-label="新建工作树"]',
        )!;
        expect(toggle.getAttribute('aria-checked')).toBe('false');
        await act(async () => toggle.click());
        const settingsBranch = (name: string) =>
          f.host.querySelector<HTMLButtonElement>(
            `.new-conversation-settings-popover button[aria-label="${name}"]`,
          )!;
        await act(async () =>
          settingsBranch('起始分支').dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', {
              key: 'Enter',
              bubbles: true,
              cancelable: true,
            }),
          ),
        );
        await f.click('dev');
        expect(f.host.querySelector('.new-conversation-worktree-summary')?.textContent).toBe(
          '工作树 · dev',
        );
        await act(async () => toggle.click());
        expect(settingsBranch('分支').textContent).toBe('main');
        await act(async () => toggle.click());
        expect(settingsBranch('起始分支').textContent).toBe('dev');
        await act(async () =>
          settingsBranch('起始分支').dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
          ),
        );
        await f.click('发送首条消息');
        await f.until(() => !!receipt);
        expect(attempt!.worktree).toEqual({ branch: 'dev' });
        expect(attempt!.targetBranch).toBeUndefined();
        expect(f.host.querySelector('.worktree-preparation')).toBeNull();
        expect(f.host.querySelector('.session-row[aria-current="page"]')).toBeNull();
        expect(f.host.querySelector('.message.user')?.textContent).toContain(
          'Original worktree input',
        );
        // Confirmed reservation transfers the exact first draft to its session.
        f.setDraftFacts(attempt!.creation.sessionId, attempt!.intent.content, 1);
        f.setDraftFacts('new-conversation', '', attempt!.preparationRevision! + 1);
        await publish('creating');
        await f.publishFirstCreation(false, true);
        const stagedFirst = staged(attempt!);
        await f.publishMessages([stagedFirst], []);
        await f.until(
          () =>
            f.host.querySelector('.message.user')?.getAttribute('data-message-id') ===
            stagedFirst.id,
        );
        await f.until(() => !!f.host.querySelector('.session-row[aria-current="page"]'));
        let selectedRow = f.host.querySelector<HTMLButtonElement>(
          '.session-row[aria-current="page"]',
        )!;
        const spinner = (row: Element | null) => row?.querySelector('[data-slot="spinner"]');
        expect(spinner(selectedRow)?.getAttribute('aria-label')).toBe('正在创建工作树');
        expect(selectedRow.getAttribute('aria-description')).toBe('正在创建工作树');
        expect(f.selected()).toBe(attempt!.creation.sessionId);
        expect(f.host.querySelector('.new-conversation-page')).toBeNull();
        expect(preparationOptions()).toBeNull();
        const composerInput = () => f.input('当前会话私有草稿')!;
        let row = f.host.querySelector('.worktree-preparation')!;
        const bubble = f.host.querySelector('.message.user')!;
        expect(bubble.textContent).toContain('Original worktree input');
        expect(bubble.querySelector('.delivery-status')).toBeNull();
        expect(
          bubble.compareDocumentPosition(row) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        const details = () => row.querySelector('.worktree-preparation-details');
        const disclosure = () => row.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
        const retryWorktree = () =>
          row.querySelector<HTMLButtonElement>(
            '.tool-activity-content[data-state="open"] button[aria-label="重试创建工作树"]',
          );
        expect(disclosure().textContent).toBe('正在创建工作树');
        expect(disclosure().getAttribute('aria-expanded')).toBe('true');
        expect(row.querySelectorAll('.shell-output')).toHaveLength(1);
        expect(details()?.querySelector('[aria-label="Git 执行日志"]')).not.toBeNull();
        expect(details()?.textContent).toContain('正在准备创建请求。');
        expect(details()?.querySelector('[data-worktree-command]')).toBeNull();
        await act(async () => disclosure().click());
        expect(disclosure().getAttribute('aria-expanded')).toBe('false');
        requestSubmitted = true;
        await f.refreshFacts();
        expect(disclosure().getAttribute('aria-expanded')).toBe('false');
        await act(async () => disclosure().click());
        expect(disclosure().getAttribute('aria-expanded')).toBe('true');
        expect(details()?.textContent).toContain('执行待核实');
        expect(
          [...details()!.querySelectorAll('[data-worktree-command]')].map(
            (command) => command.textContent,
          ),
        ).toEqual(
          [gitCommands.add, gitCommands.checkout].map((args) => ['git', ...args].join(' ')),
        );
        liveStderr = 'Preparing worktree\n';
        const log = details();
        await f.refreshFacts();
        expect(details()).toBe(log);
        expect(details()?.textContent).toContain(liveStderr);
        expect(details()?.textContent).toContain('执行中');
        expect(details()?.textContent).not.toContain('退出码');
        if (outcome === 'failed') {
          const terminal = log!.querySelector<HTMLElement>('[aria-label="Git 执行日志"]')!;
          const document = terminal.ownerDocument;
          const window = document.defaultView!;
          const selection = document.getSelection()!;
          await act(async () => {
            terminal.focus();
            terminal.dispatchEvent(
              new window.KeyboardEvent('keydown', {
                key: 'a',
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
              }),
            );
          });
          expect(selection.toString()).toContain('git worktree add');
          expect(selection.toString()).toContain('Preparing worktree');
          expect(selection.toString()).not.toContain(stagedFirst.content);
          const output = [...terminal.querySelectorAll('.worktree-log-line')].find((line) =>
            line.textContent?.includes('Preparing worktree'),
          )!;
          const range = document.createRange();
          range.selectNodeContents(output);
          selection.removeAllRanges();
          selection.addRange(range);
          liveStderr += 'Receiving content\n';
          await f.refreshFacts();
          expect(selection.toString()).toContain('Preparing worktree');
          expect(terminal.textContent).not.toContain('Receiving content');
          await act(async () => {
            selection.removeAllRanges();
            document.dispatchEvent(new window.Event('selectionchange'));
          });
          expect(terminal.textContent).toContain('Receiving content');
        }
        const stopButton = () =>
          f.host.querySelector<HTMLButtonElement>(
            '.worktree-preparation .tool-activity-content button[aria-label="取消创建工作树"]',
          );
        expect(f.host.querySelector('button[aria-label="停止任务"]')).toBeNull();
        expect(stopButton()?.disabled).toBe(false);
        expect((composerInput() as HTMLTextAreaElement).readOnly).toBe(true);
        if (outcome === 'cancelled') {
          await f.click('Other B');
          await f.until(() => f.selected() === 'b' && !!composerInput());
          expect(spinner(selectedRow)?.getAttribute('aria-label')).toBe('正在创建工作树');
          expect(spinner(f.host.querySelector('.session-row[aria-current="page"]'))).toBeNull();
          expect(stopButton()).toBeNull();
          await act(async () => selectedRow.click());
          await f.until(
            () =>
              f.selected() === attempt!.creation.sessionId &&
              !stopButton()?.disabled &&
              !!stopButton(),
          );
          await f.until(
            () =>
              f.host.querySelector('.message.user')?.getAttribute('data-message-id') ===
              stagedFirst.id,
          );
          selectedRow = f.host.querySelector<HTMLButtonElement>(
            '.session-row[aria-current="page"]',
          )!;
          row = f.host.querySelector('.worktree-preparation')!;
          expect(preparationOptions()).toBeNull();
          const stop = stopButton()!;
          await act(async () => {
            stop.focus();
            stop.click();
          });
          expect(f.calls.filter((call) => call.method === 'conversation.cancel')).toHaveLength(1);
          await f.until(() => !!row.textContent?.includes('正在取消创建工作树'));
          expect(spinner(selectedRow)?.getAttribute('aria-label')).toBe('正在取消创建工作树');
          const stopping = stopButton()!;
          expect(stopping).toBe(stop);
          expect(stopping.disabled).toBe(true);
          expect(
            Array.from(
              row.querySelectorAll<HTMLButtonElement>('.worktree-preparation-actions button'),
            ).map((button) => button.disabled),
          ).toEqual([true, true]);
          await act(async () => stopping.click());
          expect(f.calls.filter((call) => call.method === 'conversation.cancel')).toHaveLength(1);
          expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
        }
        await publish('cleaning');
        expect(spinner(selectedRow)).toBeNull();
        expect(f.host.querySelector('.worktree-preparation') === row).toBe(true);
        expect(row.textContent).toContain(outcomeLabel);
        if (outcome === 'failed') {
          expect(row.querySelector('pre')?.textContent).toContain(gitError);
          expect(row.textContent).toContain('退出码 128');
          expect(row.textContent).toContain('输出已截断');
          expect(row.textContent).toContain('检出命令未执行');
          expect(row.querySelectorAll('[data-worktree-command]')).toHaveLength(1);
          const failureSummary = () =>
            row.querySelector('.worktree-preparation-details .worktree-failure-summary');
          expect(failureSummary()?.textContent).toContain(gitError.trim());
          expect(failureSummary()?.querySelector('code')?.textContent).toBe('invalid_base_ref');
          await act(async () => disclosure().click());
          expect(disclosure().getAttribute('aria-expanded')).toBe('false');
          expect(failureSummary()).toBeNull();
          expect(retryWorktree()).toBeNull();
          await act(async () => disclosure().click());
          expect(failureSummary()?.textContent).toContain(gitError.trim());
          expect(failureSummary()?.querySelector('code')?.textContent).toBe('invalid_base_ref');
          expect(retryWorktree()).not.toBeNull();
        } else {
          expect(retryWorktree()).toBeNull();
        }
        expect(row.textContent).not.toContain('正在清理工作树');
        expect(disclosure().textContent).toBe(outcomeLabel);
        const originalBubble = () =>
          f.host.querySelector(`.message.user[data-message-id="${stagedFirst.id}"]`);
        if (outcome === 'failed') {
          expect(originalBubble()).toBe(bubble);
          expect(bubble.querySelector('.delivery-status')).toBeNull();
          expect(
            bubble.compareDocumentPosition(row) & f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
          ).toBeTruthy();
        } else expect(originalBubble()).toBeNull();
        expect(f.host.querySelector('.session-row[aria-current="page"]')).toBe(selectedRow);
        expect(promptValue(composerInput())).toBe('Original worktree input');
        expect((composerInput() as HTMLTextAreaElement).readOnly).toBe(false);
        if (outcome === 'cancelled') expect(f.host.activeElement).toBe(composerInput());
        await f.publishMessages(outcome === 'failed' ? [stagedFirst] : [], []);
        const revised = `Revised after ${outcome}`;
        await f.edit(revised, '当前会话私有草稿');
        const cleaningAction = f.host.querySelector<HTMLButtonElement>('.composer-actions button')!;
        expect(cleaningAction.getAttribute('aria-label')).toBe('发送首条消息');
        expect(cleaningAction.disabled).toBe(false);
        if (outcome === 'cancelled') {
          const independentDraft = 'Independent new conversation draft';
          await act(async () => f.flushDrafts());
          await f.click('在 Workspace 中新建对话');
          await f.until(() => !!f.input());
          expect(promptValue(f.input())).toBe('');
          expect(preparationOptions()).not.toBeNull();
          expect(f.host.querySelector('.worktree-preparation, .message.user')).toBeNull();
          await f.edit(independentDraft);
          expect(promptValue(f.input())).toBe(independentDraft);
          expect(f.host.querySelector('.worktree-preparation, .message.user')).toBeNull();
          await act(async () => selectedRow.click());
          await f.until(() => promptValue(composerInput()) === revised);
          row = f.host.querySelector('.worktree-preparation')!;
          expect(row.textContent).toContain(outcomeLabel);
          expect(preparationOptions()).toBeNull();
          await f.chooseModel();
        } else {
          await act(async () => f.flushDrafts());
          await f.remount();
          await f.until(
            () =>
              !!f.host
                .querySelector('.worktree-preparation')
                ?.textContent?.includes(outcomeLabel) &&
              originalBubble()?.textContent?.includes('Original worktree input') === true,
          );
          row = f.host.querySelector('.worktree-preparation')!;
          expect(preparationOptions()).toBeNull();
          expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
          expect(promptValue(composerInput())).toBe(revised);
          await f.chooseModel();
        }
        expect(f.host.querySelector('.worktree-preparation') === row).toBe(true);
        expect(row.textContent).toContain(outcomeLabel);
        if (outcome === 'failed') {
          expect(row.textContent).toContain(gitError);
          expect(originalBubble()?.textContent).toContain('Original worktree input');
        }
        expect(preparationOptions()).toBeNull();
        expect(promptValue(composerInput())).toBe(revised);
        expect(
          f.host.querySelector<HTMLButtonElement>('.composer-actions [aria-label="发送首条消息"]')
            ?.disabled,
        ).toBe(false);
        previous = {
          ...receipt!.worktree!,
          ...(outcome === 'failed' && { gitCommands: failedGitCommands }),
          commandId: attempt!.intent.commandId,
          sessionId: attempt!.creation.sessionId,
          workspaceId: 'w',
        };
        await f.refreshFacts();
        if (outcome === 'failed') {
          expect(retryWorktree()?.disabled).toBe(false);
          await act(async () => {
            const button = retryWorktree()!;
            button.click();
            button.click();
          });
          await f.until(
            () => f.calls.filter((call) => call.method === 'conversation.send').length > 1,
          );
          expect(retryWorktree()).toBeNull();
        } else await f.click('发送首条消息');
        const retries = f.calls.filter((call) => call.method === 'conversation.send');
        expect(retries).toHaveLength(2);
        expect(retries[1]!.creation.sessionId).toBe(attempt!.creation.sessionId);
        expect(retries[1]!.attachmentSessionId).toBe(attempt!.creation.sessionId);
        expect(retries[1]!.worktree).toEqual({ branch: 'dev' });
        expect(retries[1]!.intent.commandId).not.toBe(attempt!.intent.commandId);
        expect(retries[1]!.intent.content).toBe(revised);
        expect(f.drafts.get(attempt!.creation.sessionId)).toBe(revised);
        const retryRevision = retries[1]!.preparationRevision!;
        expect(f.draftRevision(attempt!.creation.sessionId)).toBe(retryRevision);
        await publish('creating', retries[1]);
        const stagedRetry = { ...staged(retries[1]!), seq: '2' };
        await f.publishMessages(
          outcome === 'failed' ? [stagedFirst, stagedRetry] : [stagedRetry],
          [],
        );
        const retryBubble = () =>
          f.host.querySelector(`.message.user[data-message-id="${stagedRetry.id}"]`);
        await f.until(() => retryBubble()?.textContent?.includes(revised) === true);
        expect(preparationOptions()).toBeNull();
        expect(f.host.querySelectorAll('.message.user')).toHaveLength(outcome === 'failed' ? 2 : 1);
        expect(
          row.compareDocumentPosition(retryBubble()!) &
            f.dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        const openOriginal = () =>
          act(async () =>
            f.host.querySelector<HTMLButtonElement>('.session-row[aria-label="新对话"]')!.click(),
          );
        const originalSessionId = attempt!.creation.sessionId;
        const afterSubmit = f.calls.length;
        await f.click('Other B');
        await f.until(
          () =>
            f.selected() === 'b' &&
            promptValue(composerInput()) === 'saved B' &&
            f.host
              .querySelector('.worktree-preparation')
              ?.textContent?.includes('工作树创建失败') === true,
        );
        if (outcome === 'cancelled') {
          await openOriginal();
          await f.until(() => f.selected() === originalSessionId && !!retryBubble());
          expect(promptValue(composerInput())).toBe('');
        }
        // The Main journal only consumes the revision submitted by this command.
        expect(f.draftRevision(originalSessionId)).toBe(retryRevision);
        f.setDraftFacts(originalSessionId, '', retryRevision + 1);
        consumedFrom = { commandId: retries[1]!.intent.commandId, revision: retryRevision };
        await f.resolve('accepted');
        if (outcome === 'failed') {
          await f.until(() => f.selected() === 'b' && promptValue(composerInput()) === 'saved B');
          await openOriginal();
          await f.until(() => !!releaseAcceptedDraftRead && !!retryBubble());
          expect(firstAcceptanceObservation).toBe('select');
          expect(promptValue(composerInput())).toBe('');
          await act(async () => releaseAcceptedDraftRead!());
        } else await f.refreshFacts();
        await f.until(
          () =>
            !!f.host
              .querySelectorAll('.worktree-preparation')[1]
              ?.textContent?.includes('已创建工作树'),
        );
        await f.until(
          () => !!f.host.querySelector('.composer-actions [aria-label="发送明确的新轮次"]'),
        );
        await act(async () => f.flushDrafts());
        expect(promptValue(composerInput())).toBe('');
        expect(
          f.calls
            .slice(afterSubmit)
            .some(
              (call) =>
                call.method === 'draft.write' &&
                call.sessionId === attempt!.creation.sessionId &&
                call.content === revised,
            ),
        ).toBe(false);
        expect(f.host.querySelectorAll('.message.user')).toHaveLength(outcome === 'failed' ? 2 : 1);
        expect(retryBubble()?.textContent).toContain(revised);
        expect(
          f.host.querySelectorAll('.worktree-preparation')[1]?.querySelector('button')?.textContent,
        ).toBe('已创建工作树');
        const completed = f.host.querySelectorAll('.worktree-preparation')[1]!;
        const createdToggle = completed.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
        expect(createdToggle.getAttribute('aria-expanded')).toBe('false');
        await act(async () => createdToggle.click());
        await f.refreshFacts();
        expect(createdToggle.getAttribute('aria-expanded')).toBe('true');
        const retryLog = completed.querySelector('.worktree-preparation-details')!;
        expect(retryLog.textContent).not.toContain('工作树已绑定到当前会话。');
        expect(retryLog.querySelectorAll('[data-worktree-command]')).toHaveLength(2);
        expect(retryLog.querySelectorAll('pre')).toHaveLength(1);
        expect(retryLog.textContent).toContain('Preparing worktree\n');
        expect(retryLog.textContent).toContain('HEAD is now at aaaaaaa\n');
        if (outcome === 'failed') {
          expect(f.host.querySelector('.worktree-preparation pre')?.textContent).toContain(
            gitError,
          );
          expect(f.host.querySelector('[aria-label="重试创建工作树"]')).toBeNull();
        }
        expect(f.host.querySelectorAll('.worktree-preparation')[1]?.textContent).not.toContain(
          '执行待核实',
        );
        expect(f.host.body.textContent).not.toContain('待确认');
        const later = outcome === 'failed' ? revised : `Later draft after ${outcome}`;
        await f.edit(later, '当前会话私有草稿');
        await f.click('Other B');
        await f.until(() => f.selected() === 'b' && promptValue(composerInput()) === 'saved B');
        await openOriginal();
        await f.until(
          () => f.selected() === originalSessionId && promptValue(composerInput()) === later,
        );
        await f.refreshFacts();
        expect(promptValue(composerInput())).toBe(later);
        await act(async () => f.flushDrafts());
        expect(f.drafts.get(originalSessionId)).toBe(later);
        await f.remount();
        await f.until(() => promptValue(composerInput()) === later);
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(2);
      } finally {
        await act(async () => releaseAcceptedDraftRead?.());
        await f.close();
      }
    });

  test('an unadmitted worktree send resolves its exact receipt automatically and restores the draft', async () => {
    const f = fixture(true, true, 'accept_edits', { withoutSelection: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    bridge.request = async (input) => {
      if (input.method === 'conversation.send') {
        f.calls.push(input);
        throw Error('fixture_response_loss');
      }
      if (input.method === 'conversation.lookup') {
        f.calls.push(input);
        throw Error('caller_intent_missing');
      }
      const result = await request(input);
      return input.method === 'conversation.branch' && result && 'repository' in result
        ? { ...result, worktreeAvailable: true }
        : result;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.chooseModel();
      await f.edit('Draft with lost worktree send');
      await f.click('更多设置');
      await act(async () => {
        const toggle = f.host.querySelector<HTMLButtonElement>('[role="switch"]')!;
        toggle.click();
        toggle.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
      });
      await f.click('发送首条消息');
      await f.until(() => !!f.host.body.textContent?.includes('未能启动工作树创建，草稿已保留。'));
      const [send] = f.calls.filter((call) => call.method === 'conversation.send');
      expect(send?.worktree).toEqual({ branch: undefined });
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.calls.find((call) => call.method === 'conversation.lookup')?.commandId).toBe(
        send!.intent.commandId,
      );
      expect(f.host.querySelector('.message.user')).toBeNull();
      expect(f.host.querySelector('.worktree-preparation')).toBeNull();
      expect(promptValue(f.input())).toBe('Draft with lost worktree send');
    } finally {
      await f.close();
    }
  });
}
