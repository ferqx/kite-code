import { expect, test } from 'bun:test';
import { createAskUserExtension } from '@kite-ai/agent/ask-user';
import { createConfigurationSnapshot } from '@kite-ai/agent/config';
import type { Json, ToolContext } from '@kite-ai/agent/extensions';
import type { Command, Interaction, Session } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { verifyInteractionAnswerReceipt } from '../src/controller';
import { NativeDesktop } from '../src/native';
import type { NativeBridge, NativeDraft, NativeEvent, NativeState } from '../src/native-bridge';
import {
  nextDesktopPresentation,
  prepareDesktopDom,
  promptValue,
  setPromptText,
} from './native-page-dom.fixture';

test('Native opens a single text editor and retains drafts while the original answer receipt resolves', async () => {
  let request: Json = null;
  await createAskUserExtension().tools![0]!.execute({ questions: [{ question: '发生了什么？' }] }, {
    async requestInput(value) {
      request = value;
      return null;
    },
  } as ToolContext);
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const restoreLayoutGlobals = prepareDesktopDom(dom);
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const sessions = ['a', 'b'].map((id) => ({
    id,
    workspaceId: 'w',
    rootSessionId: id,
    parentSessionId: null,
    title: `Question ${id.toUpperCase()}`,
    nextSeq: '0',
    deletedAt: null,
  })) as Session[];
  const cards: Record<string, Interaction> = Object.fromEntries(
    sessions.map((session) => [
      session.id,
      {
        id: `question-${session.id}`,
        originStoreId: 'store',
        sessionId: session.id,
        presentationSessionId: session.id,
        ancestry: [session.id],
        runId: `run-${session.id}`,
        executionId: `execution-${session.id}`,
        attempt: 1,
        kind: 'question',
        definitionId: 'ask_user',
        definitionVersion: '1',
        inputDigest: `input-${session.id}`,
        policyRevision: 'information-1',
        requiredRefs: [],
        answer: null,
        revision: '1',
        acceptedDecisionRevision: null,
        state: 'pending',
        request,
      } satisfies Interaction,
    ]),
  );
  let selected = 'a',
    omitted = true,
    unavailable = false,
    posts = 0;
  let watcher: ((event: NativeEvent) => void) | undefined;
  let submissions: NativeState['interactionSubmissions'] = [];
  const lookupIds: string[] = [];
  const { promise: holdAnswer, resolve: releaseAnswer } = Promise.withResolvers<void>();
  const { promise: lookedUp, resolve: recordLookup } = Promise.withResolvers<void>();
  const configuration = {
    modelId: 'model',
    snapshot: JSON.parse(
      JSON.stringify(
        createConfigurationSnapshot({
          modelId: 'model',
          tools: [],
          models: [
            {
              id: 'model',
              provider: 'compatible',
              model: 'Model',
              protocol: 'chat-completions',
              baseURL: 'http://127.0.0.1/v1',
            },
          ],
        }),
      ),
    ),
  };
  const state = (): NativeState => ({
    generation: 1,
    creationSubmissions: [],
    inputSubmissions: [],
    permissionSubmissions: [],
    interactionSubmissions: submissions,
    selection: {
      viewGeneration: 1,
      canReadModelOutput: false,
      storeId: 'store',
      session: sessions.find((session) => session.id === selected)!,
      runs: [
        {
          configuration,
          id: `run-${selected}`,
          sessionId: selected,
          originCommandId: `work-${selected}`,
          originStoreId: 'store',
          status: cards[selected]!.state === 'pending' ? 'waiting_interaction' : 'running',
          isActive: true,
          createdAt: 1,
          finishedAt: null,
          reason: null,
        },
      ],
      executions: [
        {
          id: `execution-${selected}`,
          sessionId: selected,
          runId: `run-${selected}`,
          originStoreId: 'store',
          kind: 'tool',
          definitionId: 'ask_user',
          definitionVersion: '1',
          status: cards[selected]!.state === 'pending' ? 'dispatching' : 'succeeded',
          result: null,
          resultRevision: '0',
          cancelRequestedAt: null,
        },
        {
          id: 'parallel-job',
          sessionId: selected,
          runId: 'original-run',
          kind: 'job',
          definitionId: 'ordinary-job',
          definitionVersion: '1',
          status: 'running',
          result: null,
          resultRevision: '0',
          cancelRequestedAt: null,
        },
      ],
      interactions: omitted ? [] : [cards[selected]!],
      interactionsAfterId: null,
    },
  });
  const bridge: NativeBridge = {
    watch(callback) {
      watcher = callback;
      return () => {
        watcher = undefined;
      };
    },
    async request(input) {
      if (input.method === 'attach') return state();
      if (input.method === 'state') {
        if (unavailable) throw new Error('read_unavailable');
        return state();
      }
      if (input.method === 'directory')
        return {
          storeId: 'store',
          workspaces: [{ id: 'w', name: 'Questions', rootUri: 'file:///workspace' }],
          sessions,
        };
      if (input.method === 'select') {
        selected = input.sessionId;
        return state();
      }
      if (input.method === 'messages')
        return { messages: [], nextAfterSeq: null, highWaterSeq: '0' };
      if (input.method === 'input.models.read' || input.method === 'conversation.models.read')
        return {
          kind: 'settings.models',
          observationId: 1,
          scope: 'user',
          storeId: 'store',
          canWrite: false,
          errors: [],
          defaultModelId: 'model',
          models: [
            {
              id: 'model',
              provider: 'compatible',
              model: 'Model',
              enabled: true,
              configured: true,
              diagnostics: [],
              reasoningEffortChoices: [],
            },
          ],
        };
      if (input.method === 'draft.read')
        return {
          id: input.sessionId,
          storeId: 'store',
          workspaceId: 'w',
          rootSessionId: input.sessionId,
          revision: 1,
          content: `  main ${input.sessionId}\n雪🙂  `,
        } satisfies NativeDraft;
      if (input.method === 'interaction.answer') {
        if (JSON.stringify(input.answer).includes('保留失败草稿'))
          throw Object.assign(Error('view_not_ready'), { code: 'view_not_ready' });
        posts++;
        const card = cards[selected]!;
        await holdAnswer;
        submissions = [
          {
            interaction: card,
            intent: {
              expectedStoreId: 'store',
              commandId: 'original-answer',
              expectedRevision: card.revision,
              answer: input.answer,
            },
            phase: 'unknown',
          },
        ];
        return null;
      }
      if (input.method === 'lookupInteraction') {
        lookupIds.push(input.commandId);
        recordLookup();
      }
      return null;
    },
  };
  Object.defineProperty(dom.window, 'kiteNative', { value: bridge });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const host = dom.window.document;
  const click = async (name: string) =>
    act(async () => {
      const button = [...host.querySelectorAll('button')].find(
        (value) => value.textContent === name || value.getAttribute('aria-label') === name,
      )!;
      expect(button).toBeDefined();
      button.click();
      if (button.classList.contains('session-row')) await nextDesktopPresentation(dom);
    });
  const text = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="自由回答"]')!;
  const mainInput = () =>
    host.querySelector<HTMLTextAreaElement>('[role="textbox"][aria-label="当前会话私有草稿"]');
  const edit = async (value: string) =>
    act(async () => {
      text().value = value;
      text().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  const refresh = async () => act(async () => watcher?.({ generation: 1, kind: 'changed' }));
  try {
    await act(async () => root.render(<NativeDesktop testDiagnostics />));
    await click('Question A');
    await click('会话工具');
    const mainDraft = '  main a\n雪🙂  ';
    const editor = mainInput()!;
    expect(promptValue(editor)).toBe(mainDraft);
    editor.setSelectionRange(3, 6);
    omitted = false;
    await refresh();
    expect(mainInput() === editor).toBe(true);
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([3, 6]);
    const form = text().form!;
    expect(form.querySelector('h3')?.textContent).toBe('发生了什么？');
    expect(form.querySelector('.questionnaire-caption')?.textContent).toBe('问题');
    expect(form.querySelector('.questionnaire-type')).toBeNull();
    expect(form.querySelector('.questionnaire-actions textarea')).toBe(text());
    expect(text().rows).toBe(1);
    expect(form.querySelectorAll('textarea')).toHaveLength(1);
    expect(form.querySelector('input[type=radio], input[type=checkbox]')).toBeNull();
    await edit('  \n  ');
    await click('提交回答');
    expect(posts).toBe(0);
    await edit('保留失败草稿');
    await click('提交回答');
    expect(host.body.textContent).toContain('回答提交失败。');
    expect(host.querySelector('.questionnaire-error')).toBeNull();
    expect(text().value).toBe('保留失败草稿');
    await edit('  original A\n雪🙂  ');
    const updatedMainDraft = `${mainDraft}后续草稿`;
    await act(async () => setPromptText(editor, updatedMainDraft));
    expect(editor.value).toBe(updatedMainDraft);
    expect(text().value).toBe('  original A\n雪🙂  ');
    const action = editor.form!.querySelector('.composer-actions button')!;
    expect(action.getAttribute('aria-label')).toBe('停止任务');
    expect(host.querySelectorAll('button[aria-label="停止任务"]')).toHaveLength(1);
    await click('定时任务');
    expect(text()).toBeNull();
    expect(mainInput()).toBeNull();
    await click('Question A');
    expect(text().value).toBe('  original A\n雪🙂  ');
    expect(posts).toBe(0);
    expect(
      [...host.querySelectorAll('button')].some((button) =>
        button.textContent?.startsWith('停止原 Job'),
      ),
    ).toBe(false);
    await click('Question B');
    expect(text().value).toBe('');
    await edit('other B');
    await click('Question A');
    expect(text().value).toBe('  original A\n雪🙂  ');
    omitted = true;
    await refresh();
    expect(text()).toBeNull();
    expect(promptValue(mainInput())).toBe(updatedMainDraft);
    unavailable = true;
    await refresh();
    omitted = unavailable = false;
    await refresh();
    expect(text().value).toBe('  original A\n雪🙂  ');
    await click('提交回答');
    expect(posts).toBe(1);
    expect(submissions).toHaveLength(0);
    const submit = host.querySelector<HTMLButtonElement>('.questionnaire button[type=submit]')!;
    const spinning = () => !!submit.querySelector('[data-button-spinner][data-active]');
    expect(text().matches(':disabled')).toBe(true);
    expect(submit.disabled).toBe(true);
    expect(spinning()).toBe(false);
    expect(host.querySelector('.question-submission')).toBeNull();
    await act(async () => Bun.sleep(550));
    expect(spinning()).toBe(true);
    await click('提交回答');
    expect(posts).toBe(1);
    expect(promptValue(mainInput())).toBe(updatedMainDraft);
    await click('Question B');
    expect(text().value).toBe('other B');
    await act(async () => releaseAnswer());
    await refresh();
    expect(submissions[0]!.intent.answer).toEqual({
      kind: 'question',
      answers: { q1: { text: '  original A\n雪🙂  ' } },
    });
    await act(async () => Promise.race([lookedUp, Bun.sleep(2000)]));
    expect(lookupIds).toContain('original-answer');
    await click('Question A');
    expect(text().matches(':disabled')).toBe(true);
    expect(text().value).toBe('  original A\n雪🙂  ');
    expect(host.querySelector('.question-submission')?.getAttribute('data-phase')).toBe('unknown');
    expect(posts).toBe(1);
    await click('Question B');
    const original = submissions[0]!;
    const receipt = {
      id: original.intent.commandId,
      originStoreId: 'store',
      sessionId: 'a',
      kind: 'interaction.answer',
      status: 'applied',
      cancelRequestedAt: null,
      receipt: {
        outcome: 'answer_saved',
        interactionId: cards.a!.id,
        decisionRevision: '2',
        cancelled: false,
      },
    } as Command;
    submissions = [
      {
        ...original,
        receipt,
        phase: verifyInteractionAnswerReceipt(cards.a!, original.intent, receipt),
      },
    ];
    await refresh();
    expect(text().value).toBe('other B');
    await click('Question A');
    expect(text()).toBeNull();
    await click('Question B');
    expect(text().value).toBe('other B');
    cards.b = { ...cards.b!, revision: '2', inputDigest: 'replacement-input' };
    await refresh();
    expect(text().value).toBe('');
    expect(posts).toBe(1);
    cards.a = {
      ...cards.a!,
      state: 'answered',
      revision: '2',
      acceptedDecisionRevision: '2',
      answer: original.intent.answer,
    };
    await click('Question A');
    expect(promptValue(mainInput())).toBe(updatedMainDraft);
    expect(host.querySelector('.composer-actions button')?.getAttribute('aria-label')).toBe(
      '排队后续输入',
    );
    expect(posts).toBe(1);
  } finally {
    releaseAnswer();
    await act(async () => root.unmount());
    restoreLayoutGlobals();
    dom.window.close();
    Object.assign(globalThis, prior);
  }
});

for (const action of ['submit', 'skip'] as const) {
  test(`Native ${action} keeps generated two- and six-label questionnaires intact`, async () => {
    const first = ['火车', '巴士'];
    const second = ['周一', '周二', '周三', '周四', '周五', '周六'];
    const accepted = Promise.withResolvers<Json>();
    let request: Json = null;
    const completion = createAskUserExtension().tools![0]!.execute(
      {
        questions: [
          { question: '选择交通方式', options: first },
          { question: '选择日期', multiple: true, options: second },
        ],
      },
      {
        async requestInput(value) {
          request = value;
          return accepted.promise;
        },
      } as ToolContext,
    );
    expect(request).toBeDefined();
    expect(request).not.toBeNull();
    const dom = new JSDOM('<div id="root"></div>', {
      url: 'http://localhost',
      pretendToBeVisual: true,
    });
    const restoreLayoutGlobals = prepareDesktopDom(dom);
    const prior = {
      window: globalThis.window,
      document: globalThis.document,
      navigator: globalThis.navigator,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
        .IS_REACT_ACT_ENVIRONMENT,
    };
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const session = {
      id: 'choice-session',
      workspaceId: 'w',
      rootSessionId: 'choice-session',
      parentSessionId: null,
      title: 'Choice questionnaire',
      nextSeq: '0',
      deletedAt: null,
    } as Session;
    const card = {
      id: 'choice-card',
      originStoreId: 'store',
      sessionId: session.id,
      presentationSessionId: session.id,
      ancestry: [session.id],
      runId: 'choice-run',
      executionId: 'choice-execution',
      attempt: 1,
      kind: 'question',
      definitionId: 'ask_user',
      definitionVersion: '1',
      inputDigest: 'choice-input',
      policyRevision: 'information-1',
      requiredRefs: [],
      answer: null,
      revision: '1',
      acceptedDecisionRevision: null,
      state: 'pending',
      request,
    } satisfies Interaction;
    const state: NativeState = {
      generation: 1,
      creationSubmissions: [],
      inputSubmissions: [],
      permissionSubmissions: [],
      interactionSubmissions: [],
      selection: {
        viewGeneration: 1,
        canReadModelOutput: false,
        storeId: 'store',
        session,
        runs: [
          {
            id: card.runId,
            sessionId: session.id,
            originCommandId: 'choice-work',
            originStoreId: 'store',
            status: 'waiting_interaction',
            isActive: true,
            createdAt: 1,
            finishedAt: null,
            reason: null,
          },
        ],
        executions: [
          {
            id: card.executionId,
            sessionId: session.id,
            runId: card.runId,
            originStoreId: 'store',
            kind: 'tool',
            definitionId: 'ask_user',
            definitionVersion: '1',
            status: 'dispatching',
            result: null,
            resultRevision: '0',
            cancelRequestedAt: null,
          },
        ],
        interactions: [card],
        interactionsAfterId: null,
      },
    };
    const answers: Json[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      async request(input) {
        if (['attach', 'state', 'select'].includes(input.method)) return state;
        if (input.method === 'directory')
          return {
            storeId: 'store',
            workspaces: [{ id: 'w', name: 'Questions', rootUri: 'file:///workspace' }],
            sessions: [session],
          };
        if (input.method === 'messages')
          return { messages: [], nextAfterSeq: null, highWaterSeq: '0' };
        if (input.method === 'interaction.answer') {
          if (input.answer.kind !== 'question') throw Error('not_question');
          answers.push(input.answer.answers);
          accepted.resolve(input.answer.answers);
        }
        return null;
      },
    };
    Object.defineProperty(dom.window, 'kiteNative', { value: bridge });
    const host = dom.window.document;
    const root = createRoot(host.getElementById('root')!);
    const query = <T extends Element>(selector: string) => host.querySelector<T>(selector)!;
    const options = (labels: string[], type: 'radio' | 'checkbox') => {
      const group = query<HTMLElement>('.questionnaire-content .questionnaire-choices');
      const localeControls = [...group.querySelectorAll<HTMLInputElement>('input')];
      expect(localeControls.map((input) => input.getAttribute('aria-label'))).toEqual(labels);
      expect(localeControls.every((input) => input.type === type && !input.checked)).toBe(true);
      expect(
        group.querySelector('.questionnaire-choice-info, .questionnaire-choice-description'),
      ).toBeNull();
      const custom = query<HTMLInputElement>(
        '.questionnaire-actions .questionnaire-custom-choice input',
      );
      expect(custom.type).toBe(type);
      expect(custom.checked).toBe(false);
      expect(host.querySelector('.questionnaire textarea')).toBeNull();
      return localeControls;
    };
    try {
      await act(async () => root.render(<NativeDesktop testDiagnostics />));
      if (!host.querySelector('.questionnaire')) {
        const row = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
          (button) =>
            button.textContent === session.title ||
            button.getAttribute('aria-label') === session.title,
        );
        if (!row) throw Error(`No selectable questionnaire session: ${host.body.textContent}`);
        await act(async () => {
          row.click();
          await nextDesktopPresentation(dom);
        });
      }
      const firstChoices = options(first, 'radio');
      await act(async () => firstChoices[1]!.click());
      expect(firstChoices[1]!.checked).toBe(true);
      await act(async () =>
        query<HTMLButtonElement>('.questionnaire-actions .questionnaire-navigation button').click(),
      );
      expect(query('.questionnaire h3').textContent).toBe('选择日期');
      const secondChoices = options(second, 'checkbox');
      const footer = query<HTMLElement>('.questionnaire-actions');
      const submit = footer.querySelector<HTMLButtonElement>('button[type=submit]')!;
      const skip = footer.querySelector<HTMLButtonElement>('.questionnaire-cancel')!;
      expect(submit.disabled).toBe(true);
      expect(skip.disabled).toBe(false);
      if (action === 'submit') {
        await act(async () => {
          secondChoices[1]!.click();
          secondChoices[5]!.click();
        });
        expect(submit.disabled).toBe(false);
        await act(async () => submit.click());
        expect(answers).toEqual([{ q1: 'q1-o2', q2: ['q2-o2', 'q2-o6'] }]);
        expect(await completion).toMatchObject({
          outcome: 'succeeded',
          details: { answers: { q1: '巴士', q2: ['周二', '周六'] } },
        });
      } else {
        await act(async () => skip.click());
        expect(answers).toEqual([null]);
        expect(await completion).toMatchObject({
          outcome: 'succeeded',
          details: { cancelled: true },
        });
      }
    } finally {
      accepted.resolve(null);
      await act(async () => root.unmount());
      restoreLayoutGlobals();
      dom.window.close();
      Object.assign(globalThis, prior);
    }
  });
}
