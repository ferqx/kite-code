import { expect, test } from 'bun:test';
import type { Execution, Interaction, Message, Run } from '@kite-ai/client';
import { act } from 'react';
import type {
  NativeBridge,
  NativeCallerMetadata,
  NativeConversationResult,
  NativeDirectory,
  NativeRequest,
  NativeState,
} from '../../../src/native-bridge';
import { promptValue, setPromptText } from '../../native-page-dom.fixture';
import { chatRunConfiguration, fixture, NativeDesktop } from './fixture';

export function registerFirstSendTests() {
  for (const outcome of ['ready', 'edited', 'new-run', 'switched'] as const)
    test(`Enter during a follow-up refresh is scoped to the original draft and Run: ${outcome}`, async () => {
      const run = {
        id: 'active',
        configuration: chatRunConfiguration(),
        sessionId: 'a',
        originStoreId: 'store',
        originCommandId: 'work',
        status: 'running',
        isActive: true,
        createdAt: 1,
        finishedAt: null,
        reason: null,
      } as Run;
      const f = fixture(true, true, 'accept_edits', { runs: [run] });
      const bridge = f.dom.window.kiteNative! as NativeBridge;
      const handle = bridge.request;
      let refreshing = false;
      const posts: Extract<NativeRequest, { method: 'submit' }>[] = [];
      bridge.request = async (request) => {
        if (request.method === 'submit') {
          posts.push(request);
          return { sessionId: request.sessionId, intent: request.intent, phase: 'accepted' };
        }
        const state = await handle(request);
        if (state && 'selection' in state && state.selection?.session.id === 'a')
          return {
            ...state,
            selection: {
              ...state.selection,
              runs: [{ ...run }],
              viewLoading: refreshing,
              activeCommand: {
                id: run.originCommandId,
                kind: 'run.start',
                sessionId: 'a',
                originStoreId: 'store',
                status: 'applied',
                receipt: { runId: run.id },
                cancelRequestedAt: null,
              },
            },
          };
        return state;
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('Original A');
        await f.edit('下一条消息', '当前会话私有草稿');
        const editor = f.input('当前会话私有草稿') as HTMLTextAreaElement;
        Object.assign(editor, { attachEvent() {}, detachEvent() {} });
        await act(async () => editor.focus());
        const send = () => f.host.querySelector<HTMLButtonElement>('[aria-label="排队后续输入"]');
        await f.until(() => send()?.disabled === false);
        refreshing = true;
        await f.refreshFacts();
        expect(f.input('当前会话私有草稿')).toBe(editor);
        const enter = () =>
          editor.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
          );
        await act(async () => {
          enter();
          enter();
        });
        expect(posts).toHaveLength(0);
        if (outcome === 'edited') await f.edit('改后的草稿', '当前会话私有草稿');
        if (outcome === 'new-run') run.id = 'replacement';
        if (outcome === 'switched') await f.click('Other B');
        refreshing = false;
        await f.refreshFacts();
        if (outcome === 'ready') {
          await f.until(() => posts.length > 0);
          expect(posts[0]?.intent).toMatchObject({
            kind: 'input.follow_up',
            afterRunId: 'active',
            content: '下一条消息',
          });
        } else if (outcome === 'edited') expect(promptValue(editor)).toBe('改后的草稿');
        await f.refreshFacts();
        expect(posts).toHaveLength(outcome === 'ready' ? 1 : 0);
      } finally {
        await f.close();
      }
    });

  test('running Composer waits for ask_user, then queues exact input and sends guidance only from the queue', async () => {
    const run = {
      id: 'active-run',
      configuration: chatRunConfiguration(),
      sessionId: 'a',
      originStoreId: 'store',
      originCommandId: 'original-work',
      status: 'running',
      isActive: true,
      createdAt: 1,
      finishedAt: null,
      reason: null,
    } as Run;
    const initial = {
      id: 'original-user',
      role: 'user',
      status: 'complete',
      sessionId: 'a',
      runId: run.id,
      seq: '1',
      content: '原任务',
      sourceIds: [run.originCommandId],
    } as Message;
    const model: Execution = {
      id: 'streaming-model',
      sessionId: 'a',
      runId: run.id,
      originStoreId: 'store',
      kind: 'model',
      definitionId: 'model',
      definitionVersion: '1',
      status: 'running',
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
    };
    const f = fixture(true, true, 'accept_edits', {
      messages: [initial],
      runs: [run],
      executions: [model],
    });
    const question: Interaction = {
      id: 'waiting-question',
      originStoreId: 'store',
      sessionId: 'a',
      presentationSessionId: 'a',
      ancestry: ['a'],
      runId: run.id,
      executionId: 'waiting-question-execution',
      attempt: 1,
      kind: 'question',
      definitionId: 'ask_user',
      definitionVersion: '1',
      inputDigest: 'input',
      policyRevision: 'policy',
      requiredRefs: [],
      request: { schema: { type: 'string' } },
      answer: null,
      revision: '1',
      acceptedDecisionRevision: null,
      state: 'pending',
    };
    const waitingExecution: Execution = {
      id: question.executionId,
      sessionId: question.sessionId,
      originStoreId: question.originStoreId,
      runId: run.id,
      kind: 'tool',
      definitionId: question.definitionId,
      definitionVersion: question.definitionVersion,
      status: 'dispatching',
      result: null,
      resultRevision: '0',
      cancelRequestedAt: null,
    };
    let questionPage: 'resolved' | 'pending' | 'omitted' = 'resolved';
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let queued: Extract<NativeRequest, { method: 'submit' }> | undefined;
    let releaseQueueReceipt: (() => void) | undefined;
    const guideReceipt = Promise.withResolvers<void>();
    let guided = false;
    let guideSaved = false;
    let guideCount = 0;
    bridge.request = async (input) => {
      if (input.method === 'submit') {
        f.calls.push(input);
        queued = input;
        await new Promise<void>((resolve) => {
          releaseQueueReceipt = resolve;
        });
        return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
      }
      if (input.method === 'input.queue.read')
        return {
          kind: 'input.queue.observation',
          scope: {
            generation: 1,
            viewSelection: input.viewSelection,
            historyEpoch: input.historyEpoch,
            storeId: 'store',
            sessionId: 'a',
            workspaceId: 'w',
          },
          readId: input.readId,
          observationId: 7,
          revision: 'a'.repeat(64),
          entries:
            queued && !guideSaved
              ? [
                  {
                    id: guided ? 'explicit-guide' : queued.intent.commandId,
                    text: 'content' in queued.intent ? queued.intent.content : '',
                    editable: true,
                    steerable: !guided,
                    afterRunId: run.id,
                    ...(guided && {
                      guidance: { originalId: queued.intent.commandId, targetRunId: run.id },
                    }),
                  },
                ]
              : [],
          submissions: [],
        };
      if (input.method === 'input.queue.close') return null;
      if (input.method === 'input.queue.steer') {
        expect(input.targetCommandId).toBe(queued!.intent.commandId);
        guideCount++;
        await guideReceipt.promise;
        guided = true;
        return {
          scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
          subjectId: 'owner',
          request: {
            kind: 'input.steer',
            commandId: 'explicit-guide',
            expectedStoreId: 'store',
            queuedInputCommandId: input.targetCommandId,
          },
          target: { kind: 'run', id: run.id, contextSelectionId: 'context' },
          bodyDigest: 'a'.repeat(64),
          requestDigest: 'b'.repeat(64),
          phase: 'accepted',
        };
      }
      const value = await request(input);
      if (value && 'selection' in value && value.selection)
        return {
          ...value,
          callerSubmissions:
            guided && queued
              ? [
                  {
                    scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
                    subjectId: 'owner',
                    request: {
                      kind: 'input.follow_up' as const,
                      commandId: queued.intent.commandId,
                      expectedStoreId: 'store',
                    },
                    target: { kind: 'after_run' as const, id: run.id },
                    bodyDigest: 'a'.repeat(64),
                    requestDigest: 'b'.repeat(64),
                    phase: 'rejected' as const,
                  },
                  {
                    scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
                    subjectId: 'owner',
                    request: {
                      kind: 'input.steer' as const,
                      commandId: 'explicit-guide',
                      expectedStoreId: 'store',
                      queuedInputCommandId: queued.intent.commandId,
                    },
                    target: { kind: 'run' as const, id: run.id },
                    bodyDigest: 'a'.repeat(64),
                    requestDigest: 'b'.repeat(64),
                    phase: 'accepted' as const,
                  },
                ]
              : [],
          selection: {
            ...value.selection,
            ...(questionPage !== 'resolved'
              ? {
                  runs: [{ ...run, status: 'waiting_interaction' as const }],
                  executions: [waitingExecution],
                  interactions: questionPage === 'pending' ? [question] : [],
                }
              : {}),
            canReadInputQueue: true,
            activeCommand: {
              id: run.originCommandId,
              kind: 'run.start',
              sessionId: 'a',
              originStoreId: 'store',
              status: 'applied',
              receipt: { runId: run.id },
              cancelRequestedAt: null,
            },
          },
        };
      return value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      const body = '独立问题 进度\n雪🙂';
      await f.edit(body, '当前会话私有草稿');
      const editor = f.input('当前会话私有草稿') as HTMLTextAreaElement;
      const action = () =>
        editor.form?.querySelector<HTMLButtonElement>('.composer-actions button');
      await f.until(() => action()?.disabled === false);
      expect(action()?.getAttribute('aria-label')).toBe('排队后续输入');
      let stopAction: HTMLButtonElement | undefined;
      for (const page of ['pending', 'omitted'] as const) {
        questionPage = page;
        await f.refreshFacts();
        if (page === 'pending') stopAction = action() ?? undefined;
        expect(stopAction).toBeDefined();
        expect(action() === stopAction).toBe(true);
        expect(action()?.getAttribute('aria-label')).toBe('停止任务');
        expect(f.input('当前会话私有草稿') === editor).toBe(true);
        expect(editor.readOnly).toBe(false);
        expect(editor.value).toBe(body);
        await act(async () => {
          editor.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
          );
          editor.form!.dispatchEvent(
            new f.dom.window.Event('submit', { bubbles: true, cancelable: true }),
          );
        });
        expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(0);
      }
      questionPage = 'resolved';
      await f.refreshFacts();
      expect(action()?.getAttribute('aria-label')).toBe('排队后续输入');
      expect(f.input('当前会话私有草稿') === editor).toBe(true);
      expect(editor.value).toBe(body);
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(0);
      await f.click('排队后续输入');
      expect(queued?.intent).toMatchObject({
        kind: 'input.follow_up',
        afterRunId: run.id,
        contextSelectionId: 'context',
        content: body,
      });
      expect(guideCount).toBe(0);
      expect(action()?.getAttribute('aria-busy')).toBe('true');
      const pendingMarker = `article[data-message-id="${queued!.intent.commandId}"]`;
      expect(!!f.host.querySelector(pendingMarker)).toBe(false);
      const partial: Message = {
        ...initial,
        id: 'live-before-guide',
        seq: '2',
        role: 'assistant',
        status: 'incomplete',
        sourceIds: [model.id],
        content: '引导前正在生成的正文',
      };
      await f.publishMessages([initial, partial], [run]);
      await f.until(() => !!f.host.querySelector('[aria-label="引导发送排队消息"]'));
      expect(action()?.hasAttribute('aria-busy')).toBe(false);
      expect(
        f.host.querySelector(`article[data-message-id="${queued!.intent.commandId}"]`),
      ).toBeNull();
      await f.edit('下一条仍未发送的草稿', '当前会话私有草稿');
      expect(action()?.disabled).toBe(true);
      const liveReply = () => f.host.querySelector('[data-message-id="live-before-guide"]');
      expect(liveReply()?.textContent).toContain('引导前正在生成的正文');
      await f.click('引导发送排队消息');
      expect(guideCount).toBe(1);
      expect(liveReply()).toBeNull();
      expect(f.host.querySelector(pendingMarker)?.textContent).toContain('独立问题 进度');
      expect(f.host.querySelectorAll('[data-queued-prompt]')).toHaveLength(0);
      await act(async () => releaseQueueReceipt?.());
      await act(async () => guideReceipt.resolve());
      await f.refreshFacts();
      expect(f.host.querySelector(pendingMarker)?.textContent).toContain('独立问题 进度');
      expect(f.host.querySelector('.turn-failure[aria-label*="本轮未能启动"]')).toBeNull();
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('下一条仍未发送的草稿');
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
      await act(async () => f.root.render(<NativeDesktop key="reopen-waiting-guidance" />));
      await f.click('Original A');
      await f.until(() => !!f.host.querySelector(pendingMarker));
      const guideBubble = f.host.querySelector(pendingMarker);
      expect(guideBubble?.textContent).toContain('独立问题 进度');
      expect(
        [...f.host.querySelectorAll('article.message.user')].map((item) =>
          item.getAttribute('data-message-id'),
        ),
      ).toEqual([initial.id, queued!.intent.commandId]);
      guideSaved = true;
      await f.publishMessages(
        [
          initial,
          {
            id: 'saved-guide',
            sessionId: 'a',
            runId: run.id,
            seq: '2',
            role: 'user',
            status: 'complete',
            content: body,
            originCommandId: 'explicit-guide',
            sourceIds: ['explicit-guide'],
            inputKind: 'input.steer',
          },
        ],
        [run],
      );
      expect(f.host.querySelectorAll('article[data-message-id="saved-guide"]')).toHaveLength(1);
      expect(f.host.querySelector('article[data-message-id="saved-guide"]') === guideBubble).toBe(
        true,
      );
      expect(!!f.host.querySelector(pendingMarker)).toBe(false);
      expect(guideCount).toBe(1);
      await act(async () => f.root.render(<NativeDesktop key="cold-guidance" />));
      await f.click('Original A');
      expect(f.host.querySelector('.turn-failure[aria-label*="本轮未能启动"]')).toBeNull();
      expect(f.host.querySelectorAll('article[data-message-id="saved-guide"]')).toHaveLength(1);
    } finally {
      guideReceipt.resolve();
      releaseQueueReceipt?.();
      await f.close();
    }
  });

  test.each([
    true,
    false,
  ])('an accepted queue input waits for its original rejection outcome before changing its draft (withdrawn: %s)', async (withdrawn) => {
    const run = {
      id: 'queue-run',
      configuration: chatRunConfiguration(),
      sessionId: 'a',
      originStoreId: 'store',
      originCommandId: 'queue-origin',
      status: 'running',
      isActive: true,
      createdAt: 1,
      finishedAt: null,
      reason: null,
    } as Run;
    const f = fixture(true, true, 'accept_edits', { runs: [run] });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const originalRequest = bridge.request.bind(bridge);
    let record: NativeCallerMetadata | undefined;
    let checking = false;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    bridge.request = async (input) => {
      if (input.method === 'submit') {
        f.calls.push(input);
        expect(input.intent.kind).toBe('input.follow_up');
        record = {
          scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
          subjectId: 'owner',
          request: {
            kind: 'input.follow_up',
            commandId: input.intent.commandId,
            expectedStoreId: 'store',
          },
          target: { kind: 'after_run', id: run.id },
          bodyDigest: 'a'.repeat(64),
          requestDigest: 'b'.repeat(64),
          phase: 'accepted',
        };
        return { sessionId: input.sessionId, intent: input.intent, phase: 'accepted' };
      }
      if (input.method === 'caller.lookup') {
        const source = record;
        if (!source) throw Error('queue_caller_test_record_missing');
        expect(input.commandId).toBe(source.request.commandId);
        if (source.phase === 'rejected' && source.withdrawn === undefined) {
          checking = true;
          await held;
          record = { ...source, withdrawn };
        }
        return record ?? source;
      }
      const value = await originalRequest(input);
      if (!value || !('generation' in value)) return value;
      return {
        ...value,
        callerSubmissions: record ? [{ ...record }] : [],
        selection: value.selection && {
          ...value.selection,
          activeCommand: {
            id: run.originCommandId,
            sessionId: run.sessionId,
            kind: 'run.start',
            status: 'applied',
            originStoreId: run.originStoreId,
            cancelRequestedAt: null,
            receipt: { runId: run.id },
          },
        },
      };
    };
    const text = '原排队输入 雪🙂';
    const editor = () => promptValue(f.input('当前会话私有草稿'));
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit(text, '当前会话私有草稿');
      await f.click('排队后续输入');
      await f.until(() => editor() === '');
      record = { ...record!, phase: 'rejected' };
      await f.refreshFacts();
      await f.until(() => checking);
      expect(editor()).toBe('');
      expect(f.host.querySelector('.native-toast-card')).toBeNull();
      await act(async () => release());
      await f.until(() => record?.withdrawn === withdrawn);
      await f.refreshFacts();
      if (withdrawn) {
        expect(editor()).toBe('');
        expect(f.host.querySelector('.native-toast-card')).toBeNull();
      } else {
        await f.until(() => editor() === text);
        expect(f.host.querySelector('.native-toast-card')?.textContent).toContain('发送失败');
      }
      expect(f.calls.filter((input) => input.method === 'submit')).toHaveLength(1);
    } finally {
      await act(async () => release());
      await f.close();
    }
  });

  test('a later confirmed original receipt consumes only its submitted draft when another Session is visible', async () => {
    for (const source of ['input', 'caller'] as const) {
      for (const later of [undefined, '', 'newer draft after submission']) {
        const f = fixture(true);
        const bridge = f.dom.window.kiteNative! as NativeBridge;
        const request = bridge.request;
        let confirmed = false;
        let submission: NativeState['inputSubmissions'][number] | undefined;
        bridge.request = async (input) => {
          if (input.method === 'submit') {
            f.calls.push(input);
            submission = {
              sessionId: input.sessionId,
              intent: {
                kind: input.intent.kind,
                expectedStoreId: input.intent.expectedStoreId,
                commandId: input.intent.commandId,
              },
              phase: 'unknown',
            };
            return submission;
          }
          const value = await request(input);
          if (!value || !('generation' in value) || !submission) return value;
          return {
            ...value,
            inputSubmissions:
              source === 'input'
                ? [{ ...submission, phase: confirmed ? 'accepted' : 'unknown' }]
                : [],
            callerSubmissions:
              source === 'caller'
                ? [
                    {
                      scope: { storeId: 'store', workspaceId: 'w', sessionId: 'a' },
                      subjectId: 'local-user',
                      target: { kind: 'session', id: 'a' },
                      bodyDigest: '0'.repeat(64),
                      requestDigest: '0'.repeat(64),
                      request: submission.intent,
                      phase: confirmed ? 'applied' : 'unknown',
                    } as NonNullable<NativeState['callerSubmissions']>[number],
                  ]
                : [],
          };
        };
        try {
          await act(async () => f.root.render(<NativeDesktop />));
          await f.click('Original A');
          await f.edit('original unknown input', '当前会话私有草稿');
          await f.click('发送明确的新轮次');
          expect(promptValue(f.input('当前会话私有草稿'))).toBe('original unknown input');
          if (later !== undefined) await f.edit(later, '当前会话私有草稿');
          await f.click('Other B');
          confirmed = true;
          await f.refreshFacts();
          expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
          await f.click('Original A');
          expect(promptValue(f.input('当前会话私有草稿'))).toBe(later ?? '');
          expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(1);
        } finally {
          await f.close();
        }
      }
    }
  });

  test('first-send loading preserves editable next drafts through Session handoff without another submission', async () => {
    for (const later of ['下一条提示词 雪🙂', '']) {
      const f = fixture(true);
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('在 Workspace 中新建对话');
        await f.edit('已经提交的首条消息');
        await f.chooseModel();
        await f.click('发送首条消息');
        const editor = f.input() as HTMLTextAreaElement;
        expect(editor.disabled).toBe(false);
        expect(editor.readOnly).toBe(false);
        expect(f.host.querySelector('.composer-action')?.getAttribute('aria-busy')).toBe('true');
        await f.edit('等待期间编辑');
        await f.edit(later);
        await act(async () => {
          editor.dispatchEvent(
            new f.dom.window.KeyboardEvent('keydown', {
              key: 'Enter',
              bubbles: true,
              cancelable: true,
            }),
          );
          f.host
            .querySelector('form.composer')!
            .dispatchEvent(new f.dom.window.Event('submit', { bubbles: true, cancelable: true }));
        });
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
        const sent = await f.resolve('accepted');
        await f.until(() => !!f.input('当前会话私有草稿'));
        expect(sent.intent.content).toBe('已经提交的首条消息');
        expect(f.input('当前会话私有草稿')).toBe(editor);
        expect(promptValue(editor)).toBe(later);
        await f.click('在 Workspace 中新建对话');
        expect(promptValue(f.input())).toBe('');
      } finally {
        await f.close();
      }
    }
  });

  for (const receiptDuringSelection of [true, false])
    test(`draft edits after creation survive the held first selection (input receipt before handoff: ${receiptDuringSelection})`, async () => {
      const f = fixture(true, true, 'accept_edits', { deferFirstRun: true });
      const nextDraft = '正在编辑的下一条消息';
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('在 Workspace 中新建对话');
        await f.edit('首条已提交的消息');
        await f.chooseModel();
        await f.click('发送首条消息');
        f.holdSelection();
        const send = await f.publishFirstCreation(true);
        await f.until(() => f.selected() === send.creation.sessionId);
        expect(f.host.querySelector('.composer-action')?.getAttribute('aria-busy')).toBe('true');

        await f.edit(nextDraft);
        expect(promptValue(f.input())).toBe(nextDraft);
        if (receiptDuringSelection) await f.resolve('accepted');
        await f.releaseSelection();
        await f.until(() => !!f.input('当前会话私有草稿'));
        expect(promptValue(f.input('当前会话私有草稿'))).toBe(nextDraft);
        expect(f.drafts.get(send.creation.sessionId)).toBe(nextDraft);

        if (!receiptDuringSelection) await f.resolve('accepted');
        expect(promptValue(f.input('当前会话私有草稿'))).toBe(nextDraft);
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      } finally {
        await f.releaseSelection();
        await f.close();
      }
    });

  for (const phase of ['accepted', 'failed'] as const)
    test(`first-send creation ends the spinner and opens the original Session before the ${phase} input receipt`, async () => {
      const f = fixture(true, true, 'accept_edits', { deferFirstRun: true });
      const prompt = '等待提交的首条消息';
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('在 Workspace 中新建对话');
        await f.edit(prompt);
        await f.chooseModel();
        await f.click('发送首条消息');
        const user = f.host.querySelector('.message.user');
        expect(user?.textContent).toContain(prompt);
        expect(f.host.querySelector('.composer-action')?.getAttribute('aria-busy')).toBe('true');
        expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe(
          '正在准备回复…',
        );

        const send = await f.publishFirstCreation(true);
        const sessionId = send.creation.sessionId;
        await f.until(() => !!f.input('当前会话私有草稿'));
        expect(f.selected()).toBe(sessionId);
        expect(f.host.querySelector('.composer-action')?.getAttribute('aria-busy')).toBeNull();
        expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe(
          '正在准备回复…',
        );
        expect(f.host.querySelector('.message.user') === user).toBe(true);
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
        expect(
          f.calls.some((call) => call.method === 'draft.write' && call.sessionId === sessionId),
        ).toBe(false);

        if (phase === 'accepted') {
          await f.edit('下一条草稿', '当前会话私有草稿');
          await act(async () => {
            f.host
              .querySelector('form.composer')!
              .dispatchEvent(new f.dom.window.Event('submit', { bubbles: true, cancelable: true }));
          });
          await f.publishMessages(
            [],
            [
              {
                id: 'running-before-send-receipt',
                sessionId,
                originStoreId: 'store',
                originCommandId: send.intent.commandId,
                isActive: true,
                status: 'running',
                configuration: chatRunConfiguration(),
                createdAt: Date.now(),
                finishedAt: null,
                reason: null,
              },
            ],
          );
          expect(f.host.querySelector('.agent-turn-running')?.textContent).toMatch(/^进行中/);
        }
        await f.resolve(phase);
        expect(promptValue(f.input('当前会话私有草稿'))).toBe(
          phase === 'failed' ? prompt : '下一条草稿',
        );
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
        expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(0);
        expect(
          f.calls.filter((call) => call.method === 'select' && call.sessionId === sessionId),
        ).toHaveLength(1);
      } finally {
        await f.close();
      }
    });

  for (const reconnect of [false, true])
    test(`the original Run ticks before its receipt and a delayed selection cannot revive it (reconnect: ${reconnect})`, async () => {
      const f = fixture(true, true, 'accept_edits', {
        provisionalFirst: true,
        deferFirstRun: true,
      });
      const bridge = f.dom.window.kiteNative! as NativeBridge;
      const request = bridge.request;
      let firstRun: NativeState['firstRun'];
      let owner: 'held' | 'unknown' = 'held';
      let disconnected = false;
      let historyEpoch = 0;
      let returned = false;
      const resumeReads = Promise.withResolvers<void>();
      let releaseSelection: (() => void) | undefined;
      const withOwner = (directory: NativeDirectory) => ({
        ...directory,
        unavailable: disconnected,
        sessions: directory.sessions.map((session) =>
          session.activity?.run
            ? {
                ...session,
                activity: {
                  ...session.activity,
                  executionOwner: owner,
                  run:
                    reconnect && !session.activity.run.isActive
                      ? { ...session.activity.run, status: 'cancelled' as const }
                      : session.activity.run,
                },
              }
            : session,
        ),
      });
      bridge.request = async (input) => {
        const result = await request(input);
        if (
          input.method === 'directory' &&
          result &&
          'workspaces' in result &&
          'sessions' in result
        )
          return withOwner(result);
        if (
          input.method === 'select' &&
          firstRun &&
          input.sessionId === firstRun.sessionId &&
          result &&
          'generation' in result &&
          result.selection
        ) {
          const selection = { ...result.selection, historyCursor: '10' };
          await new Promise<void>((resolve) => {
            releaseSelection = resolve;
          });
          returned = true;
          return { ...result, selection, historyEpoch: 0 };
        }
        if (input.method !== 'state' || !result || !('generation' in result) || !result.directory)
          return result;
        // A subsequent refresh must not mask a regression during the handoff.
        if (returned) await resumeReads.promise;
        const selected = result.selection;
        return {
          ...result,
          historyEpoch,
          firstRun: disconnected || historyEpoch ? undefined : firstRun,
          executionObservation:
            !disconnected && selected && selected.session.id === firstRun?.sessionId
              ? {
                  storeId: selected.storeId,
                  sessionId: selected.session.id,
                  workspaceId: selected.session.workspaceId,
                  generation: result.generation,
                  viewSelection: selected.viewSelection!,
                  historyEpoch,
                  observedCursor: selected.runs[0]?.isActive ? '10' : '11',
                  phase: 'fresh',
                  session: selected.session,
                  runs: selected.runs,
                  executions: [],
                }
              : undefined,
          backgroundUnavailable: disconnected,
          directory: withOwner(result.directory),
        };
      };
      const status = () =>
        [...f.host.querySelectorAll('.conversation-turn-notice, .agent-turn-status-label')].map(
          (node) => node.textContent,
        );
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('在 Workspace 中新建对话');
        await f.edit('等待回执');
        await f.chooseModel();
        await f.click('发送首条消息');
        const send = await f.publishFirstCreation(true, true);
        const sessionId = send.creation.sessionId;
        const user = f.host.querySelector('.message.user');
        const editor = f.input()!;
        await f.edit('保留这条草稿');
        await f.publishTime(sessionId, Date.now() - 70_000, 'observed', true);
        expect(status()).toEqual(['正在准备回复…']);
        const run: Run = {
          id: 'observed',
          sessionId,
          originStoreId: 'store',
          originCommandId: send.intent.commandId,
          configuration: chatRunConfiguration(),
          status: 'running',
          isActive: true,
          createdAt: Date.now() - 350,
          finishedAt: null,
          reason: null,
        };
        firstRun = { ...run, originCommandId: 'foreign' };
        await f.refreshFacts();
        expect(status()).toEqual(['正在准备回复…']);
        firstRun = run;
        await f.refreshFacts();
        expect(status()).toEqual(['进行中 1 秒']);
        await f.until(() => status()[0] === '进行中 2 秒');
        expect(f.host.querySelector('.composer-action')?.getAttribute('aria-busy')).toBe('true');
        expect(
          f.calls.some((call) => call.method === 'select' && call.sessionId === sessionId),
        ).toBe(false);
        owner = 'unknown';
        await f.refreshFacts();
        expect(status()).toEqual([]);
        owner = 'held';
        disconnected = true;
        await f.refreshFacts();
        expect(status()).toEqual([]);
        disconnected = false;
        await f.refreshFacts();
        expect(status()).toEqual(['进行中 2 秒']);
        await f.publishMessages([], [run]);
        await f.resolve('accepted');
        await f.until(() => !!releaseSelection);
        expect(status()).toEqual(['进行中 2 秒']);
        if (reconnect) {
          historyEpoch++;
          disconnected = true;
          await f.refreshFacts();
          expect(status()).toEqual([]);
          disconnected = false;
          await f.refreshFacts();
          expect(status()).toEqual(['进行中 2 秒']);
        } else {
          // The directory can know completion before the Run's finishedAt arrives.
          await f.publishTime(sessionId, Date.now() + 70_000, run.id, false);
          expect(status()).toEqual(['用时未知']);
        }
        await f.publishMessages(
          [],
          [
            {
              ...run,
              status: reconnect ? 'cancelled' : 'completed',
              isActive: false,
              finishedAt: run.createdAt + 1010,
            },
          ],
        );
        await f.publishTime(sessionId, Date.now(), run.id, false);
        const settled = reconnect ? '你已停止' : '用时 2 秒';
        expect(status()).toEqual([settled]);
        if (reconnect) {
          const header = f.host.querySelector('.session-header');
          expect(header).not.toBeNull();
          historyEpoch++;
          disconnected = true;
          await f.refreshFacts();
          expect(status()).toEqual([settled]);
          expect(f.host.querySelector('.session-header')).toBe(header);
          disconnected = false;
          await f.refreshFacts();
          expect(status()).toEqual([settled]);
        }
        await act(async () => releaseSelection?.());
        await f.until(() => !!f.input('当前会话私有草稿'));
        expect(status()).toEqual([settled]);
        expect(
          f.calls.filter((call) => call.method === 'select' && call.sessionId === sessionId),
        ).toHaveLength(1);
        expect(f.host.querySelector('.message.user')).toBe(user);
        expect(f.input('当前会话私有草稿')).toBe(editor);
        expect(promptValue(editor)).toBe('保留这条草稿');
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      } finally {
        resumeReads.resolve();
        releaseSelection?.();
        await f.close();
      }
    });

  test('a finished first Run has its duration on the pending input while saved history is held', async () => {
    const f = fixture(true, true, 'accept_edits', { deferFirstRun: true, provisionalFirst: true });
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('快速回复');
      await f.chooseModel();
      await f.click('发送首条消息');
      const send = await f.publishFirstCreation(true, true);
      const user = f.host.querySelector('.message.user');
      const run: Run = {
        id: 'quick',
        sessionId: send.creation.sessionId,
        originStoreId: 'store',
        originCommandId: send.intent.commandId,
        configuration: chatRunConfiguration(),
        status: 'completed',
        isActive: false,
        createdAt: 1000,
        finishedAt: 1108,
        reason: null,
      };
      const input: Message = {
        id: 'persisted',
        sessionId: run.sessionId,
        runId: run.id,
        role: 'user',
        originCommandId: send.intent.commandId,
        seq: '1',
        status: 'complete',
        content: send.intent.content,
      };
      await f.publishMessages(
        [
          input,
          {
            id: 'answer',
            role: 'assistant',
            sessionId: run.sessionId,
            runId: run.id,
            seq: '2',
            status: 'complete',
            content: '已收到',
          },
        ],
        [run],
      );
      f.holdHistory();
      await f.resolve('accepted');
      await f.until(() => !!f.input('当前会话私有草稿'));
      const check = () => {
        expect(f.host.querySelector('.conversation-turn-notice, .agent-turn-running')).toBeNull();
        expect(f.host.querySelectorAll('.agent-turn-status-label')).toHaveLength(1);
        expect(f.host.querySelector('.agent-turn-status-label')?.textContent).toBe('用时 1 秒');
        expect(f.host.querySelector('.message.user')).toBe(user);
        expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      };
      check();
      expect(f.host.querySelector('.message.assistant')).toBeNull();
      await f.releaseHistory();
      await f.until(() => !!f.host.querySelector('.message.assistant'));
      check();
    } finally {
      await f.releaseHistory();
      await f.close();
    }
  });

  test('an applied first input settles the message while the preparation action stays busy', async () => {
    const f = fixture(true, true, 'accept_edits', { provisionalFirst: true });
    const action = () => f.host.querySelector<HTMLButtonElement>('.composer-action')!;
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('首条消息已保存');
      await f.chooseModel();
      await f.click('发送首条消息');
      const original = f.host.querySelector('.message.user');
      expect(original?.classList.contains('sending')).toBe(true);
      expect(action().getAttribute('aria-busy')).toBe('true');
      expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');

      await f.publishFirstCreation(true);
      expect(action().getAttribute('aria-busy')).toBe('true');
      expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');
      await f.edit('下一条草稿');

      await f.publishFirstCreation(false, true);
      expect(action().getAttribute('aria-busy')).toBe('true');
      expect(action().disabled).toBe(true);
      expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');
      expect(f.host.querySelector('.message.user')).toBe(original);
      expect(original?.classList.contains('sending')).toBe(false);
      expect(promptValue(f.input())).toBe('下一条草稿');

      await f.resolve('accepted');
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('下一条草稿');
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('new conversations and pending first sends omit right-side content until Session handoff', async () => {
    const f = fixture(true);
    try {
      await act(async () => f.root.render(<NativeDesktop nativeWindow />));
      await f.until(() => !!f.host.querySelector('.native-window-titlebar'));
      const browserToggle = () => f.host.querySelector('button[aria-label="浏览面板"]');
      const summaryToggle = () => f.host.querySelector('button.environment-information-toggle');
      const expectNoRightPanels = () => {
        expect(summaryToggle()).toBeNull();
        expect(browserToggle()).toBeNull();
        expect(f.host.querySelector('button[aria-label="变更"]')).toBeNull();
        expect(f.host.querySelector('button[aria-label="执行轨迹"]')).toBeNull();
        expect(f.host.querySelector('#session-environment-information, #session-tabs')).toBeNull();
        expect(f.host.querySelector('#details-resize')?.getAttribute('data-open')).toBe('false');
      };

      await f.click('浏览面板');
      expect(browserToggle()?.getAttribute('aria-expanded')).toBe('true');
      if (summaryToggle()?.getAttribute('aria-expanded') === 'false') await f.click('显示会话摘要');
      expect(summaryToggle()?.getAttribute('aria-expanded')).toBe('true');
      await f.click('在 Workspace 中新建对话');
      expectNoRightPanels();
      await f.edit('首发时隐藏右栏');
      await f.chooseModel();
      await f.click('发送首条消息');
      expectNoRightPanels();
      expect(f.host.querySelector('.session-row[aria-current="page"]:disabled')?.textContent).toBe(
        '首发时隐藏右栏',
      );
      expect(f.host.querySelector('.breadcrumb strong')?.textContent).toBe('首发时隐藏右栏');
      expect(f.host.querySelector('.conversation-turn-notice')?.textContent).toBe('正在准备回复…');

      const send = await f.publishFirstCreation(false, false, '');
      await f.edit('接管期间继续编辑');
      const editor = f.input();
      editor?.focus();
      f.holdSelection();
      await f.resolve('accepted');
      await f.until(() => f.selected() === send.creation.sessionId);
      await f.publishTitle(send.creation.sessionId, '首发会话');
      expectNoRightPanels();
      expect(f.host.querySelector('.breadcrumb strong')?.textContent).toBe('首发会话');
      expect(
        f.host.querySelector('.session-row[aria-current="page"]')?.getAttribute('aria-label'),
      ).toBe('首发会话');

      await f.releaseSelection();
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(f.input('当前会话私有草稿')).toBe(editor);
      expect(f.host.activeElement).toBe(editor);
      expect(promptValue(editor)).toBe('接管期间继续编辑');
      expect(browserToggle()?.getAttribute('aria-expanded')).toBe('false');
      expect(summaryToggle()?.getAttribute('aria-expanded')).toBe('true');
      await f.click('隐藏会话摘要');
      await f.click('浏览面板');
      expect(browserToggle()?.getAttribute('aria-expanded')).toBe('true');
      expect(f.host.querySelector('#session-tabs [role="tab"]')?.textContent).toBe('新标签页');
      await f.click('后退');
      await f.until(() => f.host.querySelector('.breadcrumb strong')?.textContent === 'Original A');
      expect(browserToggle()?.getAttribute('aria-expanded')).toBe('true');
      expect(summaryToggle()?.getAttribute('aria-expanded')).toBe('false');
      await f.click('显示会话摘要');
      await f.click('前进');
      await f.until(() => f.host.querySelector('.breadcrumb strong')?.textContent === '首发会话');
      expect(summaryToggle()?.getAttribute('aria-expanded')).toBe('true');
    } finally {
      await f.close();
    }
  });

  test('the published Session header and selected row share the title through handoff', async () => {
    for (const { held, input, initialTitle } of [
      { held: 'selection', input: '11111111', initialTitle: '11111111' },
      { held: 'models', input: '　雪🙂  1234567尾部', initialTitle: '雪🙂 1234567' },
    ] as const) {
      const f = fixture(true, true, 'accept_edits', { originalUpdatedAt: 1000 });
      try {
        await act(async () => f.root.render(<NativeDesktop nativeWindow />));
        await f.until(() => !!f.host.querySelector('.native-window-titlebar'));
        await f.click('在 Workspace 中新建对话');
        await f.edit(input);
        await f.chooseModel();
        expect(f.host.querySelector('.session-header') === null).toBe(true);
        await f.click('发送首条消息');
        const row = f.host.querySelector<HTMLButtonElement>('.session-row[aria-current="page"]')!;
        const header = f.host.querySelector('.session-header .breadcrumb strong')!;
        expect(row.disabled).toBe(true);
        expect(row.getAttribute('aria-label')).toBe(initialTitle);
        expect(header.textContent).toBe(initialTitle);
        expect(header.closest('button')?.disabled).toBe(true);
        expect(row.getAttribute('aria-keyshortcuts')).toBeNull();
        await act(async () => {
          row.click();
          header.closest('button')?.click();
        });
        expect(f.host.querySelectorAll('[role="menu"]')).toHaveLength(0);
        expect(f.selected()).toBe('a');
        const later = Date.now() + 60_000;
        await f.publishTime('a', later, 'original');
        expect(f.host.querySelector('.session-row[aria-current="page"]') === row).toBe(true);
        const editor = f.input()!;
        editor.focus();
        const send = await f.publishFirstCreation(false, false, '');
        expect(f.host.querySelector('.session-header .breadcrumb strong') === header).toBe(true);
        expect(header.closest('button')?.disabled).toBe(false);
        expect(f.host.querySelector('.session-row') === row).toBe(true);
        expect(row.getAttribute('aria-label')).toBe(initialTitle);
        expect(header.textContent).toBe(initialTitle);
        expect(row.disabled).toBe(false);
        expect(row.getAttribute('aria-current')).toBe('page');
        expect(row.classList.contains('selected')).toBe(true);
        expect(f.host.querySelectorAll('.session-row[aria-current="page"]')).toHaveLength(1);
        expect(f.host.querySelectorAll('.sidebar [aria-current="page"]')).toHaveLength(1);
        expect(f.host.activeElement).toBe(editor);
        expect(f.selected()).toBe('a');
        expect(
          f.calls.filter(
            (call) => call.method === 'select' && call.sessionId === send.creation.sessionId,
          ),
        ).toHaveLength(0);
        await f.edit('next editable prompt');
        if (held === 'selection') f.holdSelection();
        else f.holdModels();
        await f.resolve('accepted');
        await f.until(() =>
          held === 'selection' ? f.selected() === send.creation.sessionId : f.modelsHeld(),
        );
        await f.refreshWhileSelecting();
        expect(f.host.querySelector('.session-row[aria-current="page"]')).toBe(row);
        expect(f.input()).toBe(editor);
        expect(promptValue(editor)).toBe('next editable prompt');
        await f.publishTitle(send.creation.sessionId, '数字会话');
        expect(f.host.querySelector('.session-row') === row).toBe(true);
        await f.publishTime(send.creation.sessionId, later - 1000, 'first', true);
        expect(f.host.querySelector('.session-row') === row).toBe(true);
        await f.publishTime('a', later + 100, 'original');
        expect(f.host.querySelector('.session-row') === row).toBe(true);
        if (held === 'selection') await f.publishTime('a', later + 200, 'next', true);
        else await f.publishTime(send.creation.sessionId, later - 1000, 'first');
        expect(f.host.querySelector('.session-row')?.getAttribute('aria-label')).toBe('Original A');
        await f.publishTime(send.creation.sessionId, later + 1000);
        expect(f.host.querySelector('.session-row') === row).toBe(true);
        expect(row.getAttribute('aria-label')).toBe('数字会话');
        expect(header.textContent).toBe('数字会话');
        if (held === 'selection') await f.releaseSelection();
        else await f.releaseModels();
        await f.until(() => !!f.input('当前会话私有草稿'));
        expect(f.host.querySelector('.session-row[aria-current="page"]')).toBe(row);
        expect(f.host.querySelector('.session-header .breadcrumb strong') === header).toBe(true);
        expect(header.textContent).toBe('数字会话');
        expect(f.input('当前会话私有草稿')).toBe(editor);
        expect(promptValue(editor)).toBe('next editable prompt');
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
        expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(0);
        await f.click('后退');
        await f.until(
          () => f.host.querySelector('.breadcrumb strong')?.textContent === 'Original A',
        );
        await f.click('前进');
        await f.until(
          () => f.selected() === send.creation.sessionId && !!f.input('当前会话私有草稿'),
        );
        expect(promptValue(f.input('当前会话私有草稿'))).toBe('next editable prompt');
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      } finally {
        await f.releaseSelection();
        await f.releaseModels();
        await f.close();
      }
    }
  });

  test('a late first Session directory row and receipt cannot select over a later explicit conversation', async () => {
    const f = fixture(true);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('first input left before its creation observation');
      await f.chooseModel();
      await f.click('发送首条消息');
      expect(f.host.querySelectorAll('.session-row[aria-current="page"]:disabled')).toHaveLength(1);
      await f.click('Other B');
      const row = f.host.querySelector('.session-row[aria-current="page"]');
      expect(row?.getAttribute('aria-label')).toBe('Other B');
      const send = await f.publishFirstCreation(true);
      expect(f.host.querySelector('.session-row[aria-current="page"]')).toBe(row);
      await f.resolve('accepted');
      expect(f.host.querySelector('.session-row[aria-current="page"]')).toBe(row);
      expect(f.host.querySelector('.session-header .breadcrumb strong')?.textContent).toBe(
        'Other B',
      );
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('saved B');
      expect(
        f.calls.filter(
          (call) => call.method === 'select' && call.sessionId === send.creation.sessionId,
        ),
      ).toHaveLength(0);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('accepted first-send handoff preserves edits made during target selection and model reads', async () => {
    for (const held of ['selection', 'models'] as const) {
      for (const later of ['accepted 后的新草稿 雪🙂', '']) {
        const f = fixture(true);
        try {
          await act(async () => f.root.render(<NativeDesktop />));
          await f.click('在 Workspace 中新建对话');
          await f.edit('已提交的首条消息');
          await f.chooseModel();
          await f.click('发送首条消息');
          await f.edit('回执前的旧草稿');
          if (held === 'selection') f.holdSelection();
          else f.holdModels();
          const sent = await f.resolve('accepted');
          await f.until(() =>
            held === 'selection' ? f.selected() === sent.creation.sessionId : f.modelsHeld(),
          );
          const editor = f.input() as HTMLTextAreaElement;
          expect(editor.readOnly).toBe(false);
          expect(editor.disabled).toBe(false);
          await f.edit(later);
          expect(promptValue(editor)).toBe(later);
          if (held === 'selection') await f.releaseSelection();
          else await f.releaseModels();
          await f.until(() => !!f.input('当前会话私有草稿'));
          expect(f.input('当前会话私有草稿')).toBe(editor);
          expect(promptValue(editor)).toBe(later);
          expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
          await f.click('在 Workspace 中新建对话');
          expect(promptValue(f.input())).toBe('');
        } finally {
          await f.close();
        }
      }
    }
  });

  test('a lost first-send response cannot restore text over edits or an explicit clear made while loading', async () => {
    for (const later of ['等待期间的新提示词', '']) {
      const f = fixture(true);
      const bridge = f.dom.window.kiteNative! as NativeBridge;
      const request = bridge.request;
      bridge.request = async (input) => {
        const result = await request(input);
        if (input.method === 'conversation.send') throw Error('fixture_response_loss');
        return result;
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('在 Workspace 中新建对话');
        await f.edit('原首条消息');
        await f.chooseModel();
        await f.click('发送首条消息');
        await f.edit('等待期间的临时内容');
        await f.edit(later);
        await f.resolve('unknown', false);
        expect(promptValue(f.input('当前会话私有草稿') ?? f.input())).toBe(later);
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      } finally {
        await f.close();
      }
    }
  });

  test('looking up an original first submission cannot overwrite a later prompt in its created Session', async () => {
    for (const text of ['later prompt 雪🙂', '', 'original unknown first prompt']) {
      const f = fixture(true);
      const bridge = f.dom.window.kiteNative! as NativeBridge;
      const request = bridge.request;
      bridge.request = async (input) => {
        const result = await request(input);
        if (
          input.method === 'conversation.lookup' &&
          result &&
          'kind' in result &&
          result.kind === 'conversation'
        )
          return { ...result, phase: 'accepted', code: undefined };
        return result;
      };
      try {
        await act(async () => f.root.render(<NativeDesktop />));
        await f.click('在 Workspace 中新建对话');
        await f.edit('original unknown first prompt');
        await f.chooseModel();
        await f.click('发送首条消息');
        await f.resolve('unknown');
        await f.edit('an intermediate later prompt', '当前会话私有草稿');
        await f.edit(text, '当前会话私有草稿');
        await f.until(() => f.calls.some((call) => call.method === 'conversation.lookup'));
        expect(f.host.body.textContent).not.toContain('查询原首次提交');
        expect(promptValue(f.input('当前会话私有草稿'))).toBe(text);
        expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
        expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toHaveLength(1);
      } finally {
        await f.close();
      }
    }
  });

  for (const receiptSource of ['lookup', 'submit'] as const)
    for (const failedRead of ['directory', 'select'] as const)
      test(`a first accepted ${receiptSource} receipt completes its handoff after a lost ${failedRead} read without another submission`, async () => {
        const f = fixture(true);
        const bridge = f.dom.window.kiteNative! as NativeBridge;
        const request = bridge.request;
        let lookedUp = false,
          failNext = true,
          recovered = false;
        bridge.request = async (input) => {
          const result = await request(input);
          if (
            input.method === 'conversation.lookup' &&
            result &&
            'kind' in result &&
            result.kind === 'conversation'
          ) {
            lookedUp = true;
            return { ...result, phase: 'accepted', code: undefined };
          }
          if (
            input.method === 'conversation.send' &&
            result &&
            'kind' in result &&
            result.kind === 'conversation' &&
            'stage' in result &&
            result.phase === 'accepted'
          )
            lookedUp = true;
          if (lookedUp && input.method === failedRead) {
            if (failNext) {
              failNext = false;
              throw Error('fixture_first_handoff_read_lost');
            }
            recovered = true;
          }
          return result;
        };
        try {
          await act(async () => f.root.render(<NativeDesktop />));
          await f.click('在 Workspace 中新建对话');
          await f.edit('accepted original with a lost handoff read');
          await f.chooseModel();
          await f.click('发送首条消息');
          const original = await f.resolve(
            receiptSource === 'lookup' ? 'unknown' : 'accepted',
            receiptSource === 'submit',
          );
          await f.until(() => recovered && !!f.input('当前会话私有草稿') && !f.input('新对话草稿'));
          expect(f.selected()).toBe(original.creation.sessionId);
          expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
          expect(f.host.querySelector('[role="alertdialog"]')).toBeNull();
          expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
          expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toHaveLength(
            receiptSource === 'lookup' ? 1 : 0,
          );
          if (failedRead === 'select') {
            const reads = f.calls.filter(
              (call) => call.method === 'select' && call.sessionId === original.creation.sessionId,
            );
            expect(reads).toHaveLength(2);
            expect(reads[1]).toEqual(reads[0]);
          }
          await f.edit('a later editable prompt', '当前会话私有草稿');
          await f.until(() => {
            const send = f.host.querySelector<HTMLButtonElement>('[aria-label="发送明确的新轮次"]');
            return !!send && !send.disabled;
          });
        } finally {
          await f.close();
        }
      });

  test('a published first input waits for a Run target and releases the next draft on rejection', async () => {
    const f = fixture(true, true, 'accept_edits', { deferFirstRun: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    bridge.request = async (input) => {
      const result = await request(input);
      if (input.method !== 'conversation.send' || !result || !('stage' in result)) return result;
      return {
        ...result,
        input: { intent: input.intent, sessionId: input.creation.sessionId, phase: 'accepted' },
      } as NativeConversationResult;
    };
    const action = () => f.host.querySelector<HTMLButtonElement>('.composer-action')!;
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('original first input');
      await f.chooseModel();
      await f.click('发送首条消息');
      await f.edit('retain this draft');
      const first = await f.resolve('accepted');
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(action().disabled).toBe(true);
      expect(action().getAttribute('aria-busy')).toBe('true');
      await act(async () =>
        f.host.querySelector<HTMLFormElement>('form.composer')!.requestSubmit(),
      );
      await f.observeFirstRejection(first);
      await f.until(() => !action().disabled);
      expect(action().hasAttribute('aria-busy')).toBe(false);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('retain this draft');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  test('an applied lookup cannot reopen first send before selection adopts the edited draft', async () => {
    const f = fixture(true, true, 'accept_edits', { provisionalFirst: true });
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let release: (() => void) | undefined;
    bridge.request = async (input) => {
      if (input.method !== 'conversation.lookup') return request(input);
      const send = f.calls.find((call) => call.method === 'conversation.send')!;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return {
        kind: 'conversation',
        commandId: input.commandId,
        phase: 'accepted',
        stage: 'input',
        creation: {
          input: { ...send.creation, firstInputCommandId: input.commandId },
          phase: 'created',
        },
        input: {
          intent: send.intent,
          sessionId: send.creation.sessionId,
          phase: 'applied',
          command: {
            id: input.commandId,
            kind: send.intent.kind,
            originStoreId: send.intent.expectedStoreId,
            sessionId: send.creation.sessionId,
            status: 'applied',
            cancelRequestedAt: null,
            receipt: null,
          },
        },
      } satisfies NativeConversationResult;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('original first send');
      await f.chooseModel();
      await f.click('发送首条消息');
      const first = await f.resolve('accepted', true, undefined, false);
      await f.until(() => !!release);
      await f.edit('second draft');
      const editor = f.input()!;
      f.holdSelection();
      await f.publishFirstCreation(true, true, '');
      await act(async () => release?.());
      await f.until(() => f.selected() === first.creation.sessionId);
      const submit = f.host.querySelector<HTMLButtonElement>('.composer-action')!;
      expect(submit.disabled).toBe(true);
      expect(submit.getAttribute('aria-busy')).toBe('true');
      await act(async () => {
        submit.click();
        editor.dispatchEvent(
          new f.dom.window.KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        );
        editor.closest('form')!.requestSubmit();
      });
      expect(promptValue(editor)).toBe('second draft');
      await f.releaseSelection();
      await f.until(() => !!f.input('当前会话私有草稿'));
      expect(f.input('当前会话私有草稿') === editor).toBe(true);
      expect(promptValue(editor)).toBe('second draft');
      expect(f.drafts.get(first.creation.sessionId)).toBe('second draft');
      const action = () => f.host.querySelector<HTMLButtonElement>('.composer-action')!;
      expect(action().disabled).toBe(true);
      expect(action().getAttribute('aria-busy')).toBe('true');
      await act(async () => editor.closest('form')!.requestSubmit());
      await f.publishTime(first.creation.sessionId, Date.now(), 'first-running', true);
      expect(action().classList.contains('stop-action')).toBe(false);
      await f.publishMessages(
        [],
        [
          {
            id: 'first-running',
            sessionId: first.creation.sessionId,
            originCommandId: first.intent.commandId,
            originStoreId: first.intent.expectedStoreId,
            status: 'running',
            isActive: true,
            configuration: chatRunConfiguration(),
            createdAt: Date.now(),
            finishedAt: null,
            reason: null,
          },
        ],
      );
      await f.until(() => !action().disabled);
      expect(action().getAttribute('aria-label')).toBe('排队后续输入');
      expect(action().getAttribute('aria-busy')).toBeNull();
      expect(promptValue(editor)).toBe('second draft');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'submit')).toHaveLength(0);
    } finally {
      release?.();
      await f.releaseSelection();
      await f.close();
    }
  });

  test('a first receipt lookup joins its pending selection without a new activation or losing later draft edits', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let submission: NativeState['inputSubmissions'][number] | undefined;
    let lookedUp = false;
    bridge.request = async (input) => {
      const value = await request(input);
      if (input.method === 'conversation.send') {
        submission = {
          sessionId: input.creation.sessionId,
          intent: input.intent,
          phase: 'accepted',
        };
      }
      if (input.method === 'conversation.lookup' && value && 'kind' in value) {
        lookedUp = true;
        submission = undefined;
        return { ...value, phase: 'accepted', code: undefined } as NativeConversationResult;
      }
      return value && 'generation' in value
        ? { ...value, inputSubmissions: submission ? [submission] : [] }
        : value;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('one original accepted first input');
      await f.chooseModel();
      await f.click('发送首条消息');
      f.holdSelection();
      const original = await f.resolve('accepted');
      await f.refreshWhileSelecting();
      await f.until(() => lookedUp);
      const selections = () =>
        f.calls.filter(
          (call) => call.method === 'select' && call.sessionId === original.creation.sessionId,
        );
      expect(selections()).toHaveLength(1);
      await f.edit('later edit during original selection');
      await f.releaseSelection();
      await f.until(() => !!f.input('当前会话私有草稿') && !f.input('新对话草稿'));
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('later edit during original selection');
      expect(selections()).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toHaveLength(1);
    } finally {
      await f.releaseSelection();
      await f.close();
    }
  });

  test('a held directory observation cannot block the accepted first Session handoff', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    let lookedUp = false,
      directoryHeld = false,
      releaseDirectory!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseDirectory = resolve;
    });
    bridge.request = async (input) => {
      if (lookedUp && input.method === 'directory') {
        directoryHeld = true;
        await held;
      }
      const result = await request(input);
      if (
        input.method === 'conversation.lookup' &&
        result &&
        'kind' in result &&
        result.kind === 'conversation'
      ) {
        lookedUp = true;
        return { ...result, phase: 'accepted', code: undefined };
      }
      return result;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('original accepted message');
      await f.chooseModel();
      await f.click('发送首条消息');
      const original = await f.resolve('unknown', false);
      await f.until(() => directoryHeld && !!f.input('当前会话私有草稿') && !f.input('新对话草稿'));
      expect(f.selected()).toBe(original.creation.sessionId);
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toHaveLength(1);
      await act(async () => releaseDirectory());
      expect(f.selected()).toBe(original.creation.sessionId);
    } finally {
      releaseDirectory();
      await f.close();
    }
  });

  test('querying a still unknown first creation cannot restore a preparation draft the user has cleared', async () => {
    const f = fixture(true);
    const bridge = f.dom.window.kiteNative! as NativeBridge;
    const request = bridge.request;
    bridge.request = async (input) => {
      const result = await request(input);
      if (
        input.method === 'conversation.lookup' &&
        result &&
        'kind' in result &&
        result.kind === 'conversation'
      )
        return { ...result, phase: 'unknown', creation: undefined, code: undefined };
      return result;
    };
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('在 Workspace 中新建对话');
      await f.edit('unknown first creation prompt');
      await f.chooseModel();
      await f.click('发送首条消息');
      await f.resolve('unknown', false);
      expect(promptValue(f.input())).toBe('unknown first creation prompt');
      await f.edit('');
      await f.until(() => f.calls.some((call) => call.method === 'conversation.lookup'));
      expect(f.host.body.textContent).not.toContain('查询原首次提交');
      expect(promptValue(f.input())).toBe('');
      expect(f.calls.filter((call) => call.method === 'conversation.send')).toHaveLength(1);
      expect(f.calls.filter((call) => call.method === 'conversation.lookup')).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test('switching before React commits the latest edit preserves the actual prompt event', async () => {
    const f = fixture(true);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('earlier prompt', '当前会话私有草稿');
      await act(async () => {
        await setPromptText(f.input('当前会话私有草稿')!, 'latest prompt 雪🙂');
        [...f.host.querySelectorAll<HTMLButtonElement>('.session-row')]
          .find((button) => button.textContent?.includes('Other B'))!
          .click();
      });
      await f.click('Original A');
      expect(promptValue(f.input('当前会话私有草稿'))).toBe('latest prompt 雪🙂');
      expect(f.calls.some((call) => call.method === 'submit')).toBe(false);
    } finally {
      await f.close();
    }
  });

  test('switching from a Session to global or project preparation retains the input and never inserts a model loading paragraph', async () => {
    const f = fixture(true);
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      await f.edit('会话中尚未发送的草稿', '当前会话私有草稿');
      const input = f.input('当前会话私有草稿')!,
        composer = input.closest('.composer');
      for (const entry of ['在 Workspace 中新建对话', '新对话', '在 Workspace 中新建对话']) {
        f.holdModels();
        await f.click(entry);
        expect(f.modelsHeld()).toBe(true);
        expect(f.input()).toBe(input);
        expect(input.closest('.composer')).toBe(composer);
        expect(input.hasAttribute('readonly')).toBe(false);
        const picker = f.host.querySelector('[aria-label="下一轮模型选择"]')!;
        expect(picker.getAttribute('aria-busy')).toBe('true');
        expect(picker.querySelector('[role="status"]')).toBeNull();
        expect(f.host.body.textContent).not.toContain('正在读取可选模型');
        expect(picker.querySelector<HTMLButtonElement>('[data-model-trigger]')!.disabled).toBe(
          true,
        );
        await f.edit('准备页独立草稿');
        expect(
          f.host.querySelector<HTMLButtonElement>('button[aria-label="发送首条消息"]')!.disabled,
        ).toBe(true);
        await f.releaseModels();
        expect(f.input()).toBe(input);
        expect(promptValue(input)).toBe('准备页独立草稿');
        expect(picker.hasAttribute('aria-busy')).toBe(false);
        expect(picker.querySelector<HTMLButtonElement>('[data-model-trigger]')!.disabled).toBe(
          false,
        );
        await f.click('Original A');
        await f.until(() => f.input('当前会话私有草稿') === input);
        expect(f.input('当前会话私有草稿')).toBe(input);
        expect(promptValue(input)).toBe('会话中尚未发送的草稿');
      }
      expect(
        f.calls.some((call) =>
          ['conversation.send', 'submit', 'permission.mode'].includes(call.method),
        ),
      ).toBe(false);
    } finally {
      await f.close();
    }
  });
}
