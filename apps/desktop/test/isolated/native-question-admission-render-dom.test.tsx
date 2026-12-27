import { expect, test } from 'bun:test';
import { createAskUserExtension } from '@kite-ai/agent/ask-user';
import type { Json, ToolContext } from '@kite-ai/agent/extensions';
import type { Interaction, Run } from '@kite-ai/client';
import { act } from 'react';
import { decodeNativeEvent, type NativeBridge, type NativeRequest } from '../../src/native-bridge';
import {
  chatRunConfiguration,
  fixture,
  NativeDesktop,
} from './native-new-conversation-dom/fixture';

for (const mode of ['null', 'text', 'option', 'completed'] as const) {
  const failedRead = mode === 'null';
  const terminal = mode === 'completed';
  const choice = terminal || mode === 'option';
  const asyncAsk = choice;
  test(`ask_user ${mode}${asyncAsk ? ' after the tool settles' : ''} uses one exact answer lifecycle when IPC reply is lost and refresh ${failedRead ? 'fails' : 'succeeds'}`, async () => {
    const run = {
      id: 'waiting-run',
      configuration: chatRunConfiguration(),
      sessionId: 'a',
      originStoreId: 'store',
      originCommandId: 'original-waiting-command',
      status: terminal ? 'completed' : 'waiting_interaction',
      isActive: !terminal,
      createdAt: 1,
      finishedAt: terminal ? 2 : null,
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
      policyRevision: terminal ? 'information-async-question-2' : 'policy',
      requiredRefs: [],
      request: {
        schema: {
          oneOf: [
            {
              type: 'object',
              additionalProperties: false,
              required: ['q1'],
              properties: {
                q1: choice
                  ? {
                      title: '原问题等待回答',
                      type: 'string',
                      enum: ['选项甲', 'q1-o1'],
                    }
                  : {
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
      workspaceUnavailable: !terminal,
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
          status: asyncAsk ? 'succeeded' : 'running',
          result: asyncAsk ? { status: 'pending', interactionId: interaction.id } : null,
          resultRevision: asyncAsk ? '1' : '0',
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

    const bridge = f.dom.window.kiteNative! as NativeBridge,
      request = bridge.request;
    const attempts: Extract<NativeRequest, { method: 'interaction.answer' }>[] = [];
    const stopTargets: string[] = [];
    const verifications: Extract<NativeRequest, { method: 'interaction.admission' }>[] = [];
    let stateReads = 0,
      fail = failedRead,
      accepted = false;
    bridge.request = async (input) => {
      if (input.method === 'caller.prepare' && input.intent.kind === 'command.cancel') {
        stopTargets.push(input.intent.targetCommandId);
      }
      if (input.method === 'interaction.answer') {
        attempts.push(input);
        throw Error('lost IPC reply');
      }
      if (input.method === 'state' && attempts.length) {
        stateReads++;
        if (fail) throw Error('state read lost');
      }
      if (input.method === 'interaction.admission') {
        verifications.push(input);
        return {
          kind: 'interaction.admission',
          commandId: input.commandId,
          interactionId: input.interactionId,
          revision: input.revision,
          status: 'not_admitted',
        };
      }
      const result = await request(input);
      if (accepted && input.method === 'state' && result && 'generation' in result) {
        const latest = attempts.at(-1)!;
        return {
          ...result,
          interactionSubmissions: [
            {
              interaction,
              intent: {
                expectedStoreId: 'store',
                commandId: latest.commandId!,
                expectedRevision: interaction.revision,
                answer: latest.answer,
              },
              phase: 'accepted',
              ...(terminal && {
                receipt: {
                  id: latest.commandId!,
                  originStoreId: 'store',
                  sessionId: interaction.presentationSessionId,
                  cancelRequestedAt: null,
                  kind: 'interaction.answer',
                  status: 'applied' as const,
                  receipt: {
                    outcome: 'answer_saved',
                    cancelled: false,
                    deliveryCommandId: 'deliver',
                    deliveryTargetRunId: 'different-running-task',
                  },
                },
              }),
            },
          ],
        };
      }
      return result;
    };
    const payload = {
      kind: 'question' as const,
      answers:
        mode === 'null' ? null : choice ? { q1: 'q1-o1' } : { q1: { text: '保留  原文 📝' } },
    };
    const answer = () =>
      terminal
        ? f.host.querySelector<HTMLInputElement>('input[aria-label="q1-o1"]')
        : [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(
            (b) => b.textContent === (failedRead ? '取消回答' : '提交回答'),
          );
    const answerDisabled = () => answer()?.matches(':disabled');
    const verify = () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent === '核对原答复',
      );
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      if (terminal) {
        await f.until(() => !!answer());
        expect(f.host.querySelector('.composer-actions .stop-action')).toBeNull();
        await f.click('Other B');
        await f.until(() => f.selected() === 'b' && !answer());
        f.holdSelection();
        await f.click('Original A');
        await f.until(() => f.selected() === 'a');
        const preview = answer();
        expect(preview?.closest('[inert]')).not.toBeNull();
        expect(preview).toBeDefined();
        expect(f.host.querySelectorAll('.questionnaire')).toHaveLength(1);
        expect(attempts).toHaveLength(0);
        await f.releaseSelection();
        await f.until(() => !!answer() && !answer()?.closest('[inert]'));
        expect(answer() === preview).toBe(true);
        await f.publishMessages(f.snapshot().messages, [
          run,
          {
            ...run,
            id: 'different-running-task',
            originCommandId: 'different-command',
            status: 'running',
            createdAt: 3,
            isActive: true,
            finishedAt: null,
          },
        ]);
        const send = '.composer-actions button[type="submit"]';
        await f.until(
          () => f.host.querySelector(send)?.getAttribute('aria-label') === '排队后续输入',
        );
        expect(f.host.querySelector<HTMLButtonElement>(send)?.disabled).toBe(false);
        const session = f.host.querySelector('button[aria-label="Original A"]');
        expect(
          session?.querySelector('[role="status"]') || session?.getAttribute('aria-description'),
        ).toBeTruthy();
        expect(session?.getAttribute('aria-description')).not.toContain('待用户输入');
        await f.edit('', '当前会话私有草稿');
        await f.until(() => !!f.host.querySelector('.composer-actions .stop-action'));
        expect(
          f.host.querySelector('.composer-actions .stop-action')?.hasAttribute('disabled'),
        ).toBe(false);
      }
      if (choice && !terminal) {
        await f.until(() => !!f.host.querySelector('input[aria-label="q1-o1"]'));
        await act(async () =>
          f.host.querySelector<HTMLInputElement>('input[aria-label="q1-o1"]')!.click(),
        );
      } else if (mode === 'text') {
        await f.until(() => !!f.host.querySelector('textarea[aria-label="自由回答"]'));
        await act(async () => {
          const editor = f.host.querySelector<HTMLTextAreaElement>(
            'textarea[aria-label="自由回答"]',
          )!;
          const set = Object.getOwnPropertyDescriptor(
            f.dom.window.HTMLTextAreaElement.prototype,
            'value',
          )!.set!;
          set.call(editor, '保留  原文 📝');
          editor.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
        });
      }
      await f.until(() => answerDisabled() === false);
      await act(async () => answer()!.click());
      await f.until(() => stateReads > 0);
      await f.until(() => answerDisabled() === true);
      expect(f.host.body.textContent).toContain('原问题等待回答');
      expect(attempts).toHaveLength(1);
      expect(attempts[0]).toMatchObject({
        expectedStoreId: 'store',
        sessionId: 'a',
        interactionId: interaction.id,
        revision: interaction.revision,
        answer: payload,
      });
      const commandId = attempts[0]!.commandId;
      expect(commandId).toMatch(/^[0-9a-f-]{36}$/);
      await act(async () => answer()!.click());
      expect(attempts).toHaveLength(1); // Fresh pending alone never permits a second answer.
      fail = false;
      await f.until(() => !!verify());
      await act(async () => verify()!.click());
      await f.until(() => answerDisabled() === false);
      expect(verifications).toHaveLength(1);
      expect(verifications[0]).toMatchObject({
        commandId,
        expectedStoreId: 'store',
        sessionId: 'a',
        interactionId: interaction.id,
        revision: interaction.revision,
      });
      expect(attempts).toHaveLength(1);
      await act(async () => answer()!.click());
      expect(attempts).toHaveLength(2);
      expect(attempts[1]!.commandId).not.toBe(commandId);
      expect(attempts[1]!.answer).toEqual(payload);
      expect(answerDisabled()).toBe(true);
      if (choice) {
        accepted = true;
        await f.refreshFacts();
        await f.until(() => !answer());
        expect(attempts).toHaveLength(2);
      }
      if (terminal) {
        const later = f.snapshot().runs.find((item) => item.id === 'different-running-task')!;
        const answerCommand = attempts.at(-1)!.commandId!;
        const replies = () =>
          [...f.host.querySelectorAll('.message.user')].filter((node) =>
            node.textContent?.includes('原问题等待回答'),
          );
        await f.until(() => replies().length === 1);
        expect(replies()[0]?.textContent).toContain('q1-o1');
        const preview = replies()[0]!;
        expect(preview.getAttribute('data-input-kind')).toBe('input.steer');
        expect(preview.closest('.agent-turn-content')).not.toBeNull();
        await f.publishMessages(
          [
            ...f.snapshot().messages,
            {
              id: 'accepted-later-reply',
              role: 'user',
              status: 'complete',
              inputKind: 'interaction.answer',
              answerDeliveryKind: 'input.steer',
              sessionId: interaction.sessionId,
              runId: later.id,
              seq: '2',
              sourceIds: [answerCommand, interaction.executionId],
              originCommandId: answerCommand,
              content: JSON.stringify({
                kind: 'ask_user.reply',
                status: 'answered',
                interactionId: interaction.id,
                originRunId: run.id,
                questions: [{ questionId: 'q1', question: '原问题等待回答', answer: '原答案甲' }],
              }),
            },
          ],
          [run, later],
        );
        await f.until(() => !!f.host.body.textContent?.includes('原答案甲'));
        expect(replies()).toHaveLength(1);
        expect(replies()[0] === preview).toBe(true);
        expect(replies()[0]?.getAttribute('data-input-kind')).toBe('input.steer');
        expect(replies()[0]?.textContent).not.toContain('q1-o1');
        expect(f.host.body.textContent).not.toContain('"interactionId"');
        await act(async () =>
          f.host.querySelector<HTMLButtonElement>('.composer-actions .stop-action')!.click(),
        );
        await f.until(() => stopTargets.length === 1);
        expect(stopTargets).toEqual([later.originCommandId]);
      }
    } finally {
      await f.close();
    }
  });
}

test('compact accepted journal identity clears only its exact question draft, not newer or unrelated drafts', async () => {
  const { acceptedAnswerDraftKey } = await import('../../src/desktop/use-session-selection');
  const { questionDraftKey } = await import('@kite-ai/ui');
  const card = {
    id: 'question',
    revision: '1',
    originStoreId: 'store',
    sessionId: 'source',
    presentationSessionId: 'parent',
    kind: 'question',
    inputDigest: 'digest',
  } as Interaction;
  const row: import('../../src/native-bridge').NativeAnswerMetadata = {
    scope: { storeId: 'store', sessionId: 'parent', workspaceId: 'w', contextSelectionId: 'c' },
    subjectId: 'subject',
    interaction: {
      id: card.id,
      revision: card.revision,
      sessionId: card.sessionId,
      kind: 'question',
      inputDigest: card.inputDigest,
    },
    request: { expectedStoreId: 'store', commandId: 'command', expectedRevision: '1' },
    bodyDigest: 'body',
    requestDigest: 'request',
    phase: 'accepted',
    association: 'current',
  };
  expect(acceptedAnswerDraftKey(row)).toBe(questionDraftKey(card));
  const different = [
    { revision: '2' },
    { inputDigest: 'changed' },
    { sessionId: 'other-source' },
    { presentationSessionId: 'other-parent' },
    { originStoreId: 'other-store' },
  ];
  const drafts = new Map(
    [card, ...different.map((change) => ({ ...card, ...change }))].map((value) => [
      questionDraftKey(value),
      'draft',
    ]),
  );
  const exact = acceptedAnswerDraftKey(row);
  if (exact) drafts.delete(exact);
  expect(drafts.size).toBe(5);
  for (const phase of ['submitting', 'unknown', 'failed'] as const)
    expect(acceptedAnswerDraftKey({ ...row, phase })).toBeUndefined();
  expect(
    acceptedAnswerDraftKey({ ...row, interaction: { ...row.interaction, sessionId: undefined } }),
  ).toBeUndefined();
  expect(
    acceptedAnswerDraftKey({ ...row, interaction: { ...row.interaction, inputDigest: undefined } }),
  ).toBeUndefined();
  expect(
    acceptedAnswerDraftKey({ ...row, request: { ...row.request, expectedRevision: '2' } }),
  ).toBeUndefined();
  expect(
    acceptedAnswerDraftKey({ ...row, request: { ...row.request, expectedStoreId: 'other' } }),
  ).toBeUndefined();
});

test('only this conversation shows an undelivered answer error, without inventing a message or sending again', async () => {
  const f = fixture(true, false, 'auto');
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  let notify!: Parameters<NativeBridge['watch']>[0];
  const watch = bridge.watch;
  bridge.watch = (listener) => {
    notify = listener;
    return watch(listener);
  };
  const rejection = {
    kind: 'question.deliveryRejected',
    generation: 1,
    storeId: 'store',
    sessionId: 'a',
  } as const;
  const message = '回答已保存，但未发送给助手。';
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    const composer = f.input('当前会话私有草稿');
    const count = f.host.querySelectorAll('.message.user').length;
    expect(decodeNativeEvent({ ...rejection, answer: 'secret' })).toBeUndefined();
    for (const other of [{ sessionId: 'b' }, { storeId: 'other' }, { generation: 2 }]) {
      await act(async () => notify({ ...rejection, ...other }));
      expect(f.host.body.textContent).not.toContain(message);
    }
    await act(async () => notify(decodeNativeEvent(rejection)!));
    expect(f.host.body.textContent).toContain(message);
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(count);
    expect(f.input('当前会话私有草稿')).toBe(composer);
    expect(f.calls.some((input) => input.method === 'interaction.answer')).toBe(false);
  } finally {
    await f.close();
  }
});

function asyncQuestionCards() {
  const choice = (id: string, title: string) => ({ const: id, title });
  return [
    {
      id: 'single',
      questionId: 'q1',
      field: { anyOf: [choice('x', 'Pick X'), choice('y', 'Pick Y')] },
    },
    {
      id: 'custom',
      questionId: 'q2',
      field: {
        type: 'object',
        properties: { text: { type: 'string', minLength: 1 } },
        required: ['text'],
        additionalProperties: false,
      },
    },
    {
      id: 'multi',
      questionId: 'q3',
      field: {
        type: 'array',
        items: { type: 'string', oneOf: [choice('u', 'Pick U'), choice('v', 'Pick V')] },
        minItems: 1,
        maxItems: 2,
        uniqueItems: true,
      },
    },
    {
      id: 'skip',
      questionId: 'q1',
      field: { anyOf: [choice('p', 'Pick P'), choice('q', 'Pick Q')] },
    },
  ].map(
    ({ id, questionId, field }, index) =>
      ({
        id,
        originStoreId: 'store',
        sessionId: 'a',
        presentationSessionId: 'a',
        ancestry: ['a'],
        runId: 'completed-origin',
        executionId: index < 3 ? 'shared-tool-execution' : 'another-tool-execution',
        attempt: 1,
        kind: 'question',
        definitionId: 'ask_user',
        definitionVersion: '1',
        inputDigest: 'digest',
        policyRevision: 'information-async-question-2',
        requiredRefs: [],
        request: {
          schema: {
            oneOf: [
              {
                type: 'object',
                properties: { [questionId]: { ...field, title: id } },
                required: [questionId],
                additionalProperties: false,
              },
              { const: null, title: '取消回答' },
            ],
          },
        },
        answer: null,
        revision: '1',
        acceptedDecisionRevision: null,
        state: 'pending',
      }) as Interaction,
  );
}

test('one async questionnaire keeps edited answers local through paging, skips and session changes, then publishes one message', async () => {
  const card = asyncQuestionCards()[0]!;
  const posted = await createAskUserExtension().tools![0]!.execute(
    {
      questions: [
        { question: '选择区域？', options: ['东区', '西区'] },
        { question: '补充说明？' },
        { question: '输出格式？', multiple: true, options: ['表格', '文本'] },
      ],
    },
    {
      async postQuestion(request: Json) {
        card.request = request;
        return card.id;
      },
    } as ToolContext,
  );
  expect(posted.details).toEqual({ status: 'pending', interactionId: card.id });
  const options = { interactions: [card] };
  const f = fixture(true, false, 'auto', options);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const original = bridge.request;
  const submissions: Extract<NativeRequest, { method: 'interaction.answer' }>[] = [];
  let accepted = false;
  bridge.request = async (input) => {
    if (input.method === 'interaction.answer') {
      submissions.push(input);
      throw Error('response delayed');
    }
    const result = await original(input);
    if (accepted && input.method === 'state' && result && 'generation' in result) {
      const sent = submissions[0]!;
      return {
        ...result,
        interactionSubmissions: [
          {
            interaction: card,
            phase: 'accepted',
            intent: {
              expectedStoreId: 'store',
              commandId: sent.commandId!,
              expectedRevision: card.revision,
              answer: sent.answer,
            },
            receipt: {
              kind: 'interaction.answer',
              status: 'applied',
              id: sent.commandId!,
              originStoreId: 'store',
              sessionId: 'a',
              cancelRequestedAt: null,
              receipt: {
                outcome: 'answer_saved',
                cancelled: false,
                deliveryCommandId: 'delivery',
                deliveryTargetRunId: null,
              },
            },
          },
        ],
      };
    }
    return result;
  };
  const step = () => f.host.querySelector('.questionnaire-progress [role="status"]')?.textContent;
  const option = (title: string) =>
    f.host.querySelector<HTMLInputElement>(`input[aria-label="${title}"]`)!;
  const pick = async (title: string) => act(async () => option(title).click());
  const submit = () =>
    f.host.querySelector<HTMLButtonElement>('.questionnaire button[type="submit"]')!;
  const replies = () =>
    [...f.host.querySelectorAll('.message.user')].filter((el) =>
      el.textContent?.includes('选择区域？'),
    );
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.until(() => step() === '1/3');
    expect(f.host.querySelectorAll('.questionnaire-progress')).toHaveLength(1);
    expect(f.host.body.textContent).not.toContain('待答 1 题');
    expect(option('表格').matches(':disabled')).toBe(true);
    await pick('东区');
    await f.click('下一题');
    await f.click('查看下一题');
    await pick('文本');
    expect(submit().disabled).toBe(true);
    await f.click('上一题');
    await f.click('跳过');
    expect(step()).toBe('3/3');
    expect(submit().disabled).toBe(false);
    await f.click('上一题');
    expect(f.host.querySelector('.questionnaire-cancel')?.getAttribute('aria-pressed')).toBe(
      'true',
    );
    await f.click('上一题');
    expect(option('东区').checked).toBe(true);
    await pick('西区');
    // A different invocation can arrive while the user is still editing this group.
    options.interactions = [card, asyncQuestionCards()[3]!];
    await f.refreshFacts();
    await f.until(() => !!f.host.querySelector('button[aria-label="下一组问题"]'));
    await f.click('下一组问题');
    expect(option('西区').closest('[inert]')).not.toBeNull();
    expect(option('Pick P').closest('[inert]')).toBeNull();
    await f.click('上一组问题');
    expect(option('西区').checked).toBe(true);
    options.interactions = [card];
    await f.refreshFacts();
    await f.until(() => !f.host.querySelector('.native-async-question-heading'));
    await f.click('Other B');
    await f.until(() => f.selected() === 'b' && !step());
    await f.click('Original A');
    await f.until(() => step() === '1/3' && !option('西区').closest('[inert]'));
    expect(option('西区').checked).toBe(true);
    await f.click('下一题');
    await f.click('下一题');
    expect(option('文本').checked).toBe(true);
    await pick('表格');
    expect(submissions).toEqual([]);
    expect(replies()).toHaveLength(0);
    const composer = f.input('当前会话私有草稿');
    await act(async () => {
      submit().click();
      submit().click();
    });
    await f.until(() => submissions.length === 1 && submit().disabled);
    expect(submissions[0]).toMatchObject({
      interactionId: card.id,
      answer: { kind: 'question', answers: { q1: 'q1-o2', q2: null, q3: ['q3-o1', 'q3-o2'] } },
    });
    expect(replies()).toHaveLength(0);
    await f.click('上一题');
    expect(step()).toBe('3/3');
    accepted = true;
    await f.refreshFacts();
    await f.until(() => replies().length === 1 && !step());
    const preview = replies()[0]!;
    expect(preview.textContent).toBe('选择区域？西区输出格式？表格, 文本');
    expect(f.input('当前会话私有草稿')).toBe(composer);
    const command = submissions[0]!.commandId!;
    options.interactions = [];
    await f.publishMessages(
      [
        {
          id: 'saved-group',
          seq: '1',
          role: 'user',
          status: 'complete',
          sessionId: card.sessionId,
          inputKind: 'interaction.answer',
          answerDeliveryKind: 'input.follow_up',
          runId: 'answer-run',
          originCommandId: command,
          sourceIds: [command, card.executionId],
          content: JSON.stringify({
            kind: 'ask_user.reply',
            status: 'answered',
            interactionId: card.id,
            originRunId: card.runId,
            questions: [
              { questionId: 'q1', question: '选择区域？', answer: '西区' },
              { questionId: 'q3', question: '输出格式？', answer: ['表格', '文本'] },
            ],
          }),
        },
      ],
      [],
    );
    await f.until(() => !!preview.querySelector('button[aria-label="复制本轮用户消息"]'));
    expect(replies()).toHaveLength(1);
    expect(replies()[0] === preview).toBe(true);
    expect(preview.textContent).not.toContain('补充说明');
    expect(submissions).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('late approvals sit above the pending questions and page independently without losing a draft', async () => {
  const questions = asyncQuestionCards().slice(0, 2);
  const run: Run = {
    id: 'waiting-for-approval',
    sessionId: 'a',
    originStoreId: 'store',
    originCommandId: 'work',
    status: 'waiting_interaction',
    isActive: true,
    createdAt: 1,
    finishedAt: null,
    reason: null,
    configuration: chatRunConfiguration(),
  };
  const approvals = ['first', 'second'].map(
    (id): Interaction => ({
      ...questions[0]!,
      id,
      inputDigest: id,
      runId: run.id,
      executionId: `approval-${id}`,
      definitionId: 'web.search',
      kind: 'approval',
      policyRevision: 'policy',
      request: {
        definitionId: 'web.search',
        definitionVersion: '1',
        input: { query: id },
        options: [
          { optionId: 'once', kind: 'once', presentation: { label: '允许一次', details: [] } },
        ],
      },
    }),
  );
  const options = { interactions: questions };
  const f = fixture(true, true, 'auto', options);
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  const sent: string[] = [];
  bridge.request = async (input) => {
    if (input.method === 'interaction.answer') {
      sent.push(input.interactionId);
      throw Error('no automatic answers');
    }
    return request(input);
  };
  const group = () => f.host.querySelector('.native-async-question-group');
  const approval = () => f.host.querySelector('.native-approval-group');
  const page = () => group()?.querySelector('[role="status"]')?.textContent;
  const next = async (label: string) =>
    act(async () =>
      f.host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(),
    );
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.until(() => page() === '1/2');
    await next('下一题');
    const text = group()!.querySelector('textarea')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(
        f.dom.window.HTMLTextAreaElement.prototype,
        'value',
      )!.set!;
      set.call(text, '保留第二题的回答');
      text.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
    });
    options.interactions = [...questions, ...approvals];
    await f.publishMessages([], [run]);
    await f.until(() => !!approval());
    expect(group()?.previousElementSibling).toBe(approval());
    expect(page()).toBe('2/2');
    expect(approval()?.textContent).toContain('1/2');
    await next('下一项审批');
    expect(approval()?.textContent).toContain('2/2');
    expect(page()).toBe('2/2');
    await next('下一题');
    expect(page()).toBe('1/2');
    expect(approval()?.textContent).toContain('2/2');
    options.interactions = [questions[1]!];
    await f.publishMessages([], []);
    await f.until(() => !approval() && page() === '待答 1 题');
    expect(group()?.querySelector('textarea')).toBe(text);
    expect(text.value).toBe('保留第二题的回答');
    expect(text.closest('[inert]')).toBeNull();
    expect(sent).toEqual([]);
  } finally {
    await f.close();
  }
});

test('legacy split questions keep their own drafts, pending submissions and focus when paged or settled', async () => {
  const cards = asyncQuestionCards();
  const f = fixture(true, false, 'auto', {
    interactions: [cards[2]!, cards[3]!, cards[0]!, cards[1]!],
  });
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const watch = bridge.watch;
  let notify!: Parameters<NativeBridge['watch']>[0];
  bridge.watch = (listener) => {
    notify = listener;
    return watch(listener);
  };
  const request = bridge.request;
  const submitted: Extract<NativeRequest, { method: 'interaction.answer' }>[] = [];
  let acceptedCount = 0;
  let skipReceipt = false;
  bridge.request = async (input) => {
    if (input.method === 'interaction.answer') {
      submitted.push(input);
      throw Error('retained pending receipt fixture');
    }
    const result = await request(input);
    if (input.method === 'state' && result && 'generation' in result) {
      return {
        ...result,
        answerSubmissions: skipReceipt
          ? [
              {
                scope: {
                  storeId: 'store',
                  sessionId: 'a',
                  workspaceId: 'w',
                  contextSelectionId: 'c',
                },
                subjectId: 'subject',
                interaction: {
                  id: cards[3]!.id,
                  revision: cards[3]!.revision,
                  sessionId: cards[3]!.sessionId,
                  kind: 'question',
                  inputDigest: cards[3]!.inputDigest,
                },
                request: {
                  expectedStoreId: 'store',
                  commandId: submitted[3]!.commandId!,
                  expectedRevision: cards[3]!.revision,
                },
                bodyDigest: 'verified-body',
                requestDigest: 'verified-request',
                phase: 'accepted',
                association: 'current',
              },
            ]
          : [],
        interactionSubmissions: submitted.slice(0, acceptedCount).map((latest) => ({
          interaction: cards.find((card) => card.id === latest.interactionId)!,
          intent: {
            expectedStoreId: 'store',
            commandId: latest.commandId!,
            expectedRevision: latest.revision,
            answer: latest.answer,
          },
          phase: 'accepted',
        })),
      };
    }
    return result;
  };
  const count = () => f.host.querySelector('.native-async-question-heading [role="status"]');
  const question = (index: number) =>
    f.host.querySelectorAll('.native-async-question-group .questionnaire')[index]!;
  const visible = () =>
    [...f.host.querySelectorAll('.native-async-question-group h3')]
      .filter((el) => !el.closest('[inert], [aria-hidden="true"]'))
      .map((el) => el.textContent);
  const pager = (label: '上一题' | '下一题') =>
    f.host.querySelector<HTMLButtonElement>(
      `.native-async-question-heading button[aria-label="${label}"]`,
    );
  const move = async (label: '上一题' | '下一题', expected: string) => {
    const control = pager(label)!;
    await act(async () => {
      control.focus();
      control.click();
    });
    expect(f.host.activeElement).toBe(control);
    expect(visible()).toEqual([expected]);
  };
  const button = (index: number, label: string) =>
    [...question(index).querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent === label,
    );
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.until(() => !!question(3));
    expect(f.host.querySelectorAll('.native-async-question-group')).toHaveLength(1);
    expect(f.host.querySelectorAll('.native-async-question-heading')).toHaveLength(1);
    expect(f.host.querySelector('.native-async-question-heading > span')?.textContent).toBe('问题');
    expect(count()?.textContent).toBe('1/4');
    expect(count()?.getAttribute('aria-label')).toBe('待答 4 题');
    expect(visible()).toEqual(['single']);
    await move('上一题', 'skip');
    expect(count()?.textContent).toBe('4/4');
    await move('下一题', 'single');
    expect(submitted).toHaveLength(0);
    expect(
      [...f.host.querySelectorAll('.native-async-question-group h3')].map(
        (item) => item.textContent,
      ),
    ).toEqual(['single', 'custom', 'multi', 'skip']);
    expect(button(0, '提交回答')).toBeUndefined();
    expect(f.input('当前会话私有草稿')).not.toBeNull();
    const first = question(0).querySelector<HTMLInputElement>('[aria-label="Pick X"]')!;
    const second = question(0).querySelector<HTMLInputElement>('[aria-label="Pick Y"]')!;
    await act(async () => {
      first.focus();
      first.dispatchEvent(
        new f.dom.window.KeyboardEvent('keydown', {
          key: 'ArrowRight',
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(f.host.activeElement).toBe(second);
    expect(submitted).toHaveLength(0);
    await act(async () => first.click());
    await f.until(() => submitted.length === 1);
    expect(submitted[0]).toMatchObject({
      interactionId: 'single',
      answer: { kind: 'question', answers: { q1: 'x' } },
    });
    await move('下一题', 'custom');
    const text = question(1).querySelector('textarea')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(
        f.dom.window.HTMLTextAreaElement.prototype,
        'value',
      )!.set!;
      set.call(text, '  自由回答\n第二行  ');
      text.dispatchEvent(new f.dom.window.Event('input', { bubbles: true }));
    });
    await move('下一题', 'multi');
    await act(async () => {
      question(2).querySelector<HTMLInputElement>('[aria-label="Pick U"]')!.click();
      question(2).querySelector<HTMLInputElement>('[aria-label="Pick V"]')!.click();
    });
    expect(submitted).toHaveLength(1);
    await move('上一题', 'custom');
    expect(question(1).querySelector('textarea')).toBe(text);
    expect(text.value).toBe('  自由回答\n第二行  ');
    await act(async () => button(1, '提交回答')!.click());
    await move('下一题', 'multi');
    expect(question(2).querySelectorAll('input:checked')).toHaveLength(2);
    await act(async () => button(2, '提交回答')!.click());
    await move('下一题', 'skip');
    expect(button(3, '取消回答')?.disabled).toBe(false);
    await act(async () => button(3, '取消回答')!.click());
    await f.until(() => submitted.length === 4);
    expect(
      submitted.slice(1).map(({ interactionId, answer }) => ({ interactionId, answer })),
    ).toEqual([
      {
        interactionId: 'custom',
        answer: { kind: 'question', answers: { q2: { text: '  自由回答\n第二行  ' } } },
      },
      { interactionId: 'multi', answer: { kind: 'question', answers: { q3: ['u', 'v'] } } },
      { interactionId: 'skip', answer: { kind: 'question', answers: null } },
    ]);
    expect(count()?.textContent).toBe('4/4'); // Unconfirmed sends still count.
    const userMessages = f.host.querySelectorAll('.message.user').length;
    const originalComposer = f.input('当前会话私有草稿');
    skipReceipt = true;
    await f.refreshFacts(); // Only the verified close receipt changes; no newer message or Run.
    await f.until(() => count()?.textContent === '3/3');
    expect(visible()).toEqual(['multi']);
    expect(
      [...f.host.querySelectorAll('.native-async-question-group h3')].map(
        (item) => item.textContent,
      ),
    ).toEqual(['single', 'custom', 'multi']);
    expect(f.host.querySelectorAll('.message.user')).toHaveLength(userMessages);
    expect(f.host.body.textContent).not.toContain('已跳过');
    expect(f.input('当前会话私有草稿')).toBe(originalComposer);
    for (const remaining of [2, 1, 0]) {
      acceptedCount = 3 - remaining;
      await f.refreshFacts();
      await f.until(() =>
        remaining
          ? count()?.textContent === (remaining === 2 ? '2/2' : '待答 1 题')
          : count() === null,
      );
      expect(visible()).toEqual(remaining ? ['multi'] : []);
      if (remaining < 2) {
        expect(pager('上一题')).toBeNull();
        expect(pager('下一题')).toBeNull();
      }
      expect(submitted).toHaveLength(4);
      expect(f.host.querySelectorAll('.message.user')).toHaveLength(userMessages + acceptedCount);
      expect(f.input('当前会话私有草稿')).toBe(originalComposer);
      expect(f.host.querySelectorAll('.native-async-question-group .questionnaire')).toHaveLength(
        remaining,
      );
    }
    const replies = () =>
      [...f.host.querySelectorAll('.message.user')]
        .slice(userMessages)
        .map((node) => node.textContent);
    expect(replies()).toEqual([
      'singlePick X',
      'custom  自由回答\n第二行  ',
      'multiPick U, Pick V',
    ]);
    const rejection = {
      kind: 'question.deliveryRejected',
      generation: 1,
      storeId: 'store',
      sessionId: 'a',
      answerCommandId: submitted[1]!.commandId,
    };
    expect(decodeNativeEvent({ ...rejection, answerCommandId: '' })).toBeUndefined();
    await act(async () => notify(decodeNativeEvent(rejection)!));
    await f.refreshFacts();
    expect(replies()).toEqual(['singlePick X', 'multiPick U, Pick V']);
    expect(submitted).toHaveLength(4);
    expect(f.input('当前会话私有草稿')).not.toBeNull();
  } finally {
    await f.close();
  }
});
