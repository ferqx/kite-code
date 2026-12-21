import { expect, test } from 'bun:test';
import type { Interaction, Run } from '@kite-ai/client';
import { act } from 'react';
import type { NativeBridge, NativeRequest } from '../../src/native-bridge';
import {
  chatRunConfiguration,
  fixture,
  NativeDesktop,
} from './native-new-conversation-dom/fixture';

for (const mode of ['null', 'text', 'option'] as const) {
  const failedRead = mode === 'null';
  test(`ask_user ${mode} uses one exact answer lifecycle when IPC reply is lost and refresh ${failedRead ? 'fails' : 'succeeds'}`, async () => {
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
                q1:
                  mode === 'option'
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

    const bridge = f.dom.window.kiteNative! as NativeBridge,
      request = bridge.request;
    const attempts: Extract<NativeRequest, { method: 'interaction.answer' }>[] = [];
    const verifications: Extract<NativeRequest, { method: 'interaction.admission' }>[] = [];
    let stateReads = 0,
      fail = failedRead,
      accepted = false;
    bridge.request = async (input) => {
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
            },
          ],
        };
      }
      return result;
    };
    const payload = {
      kind: 'question' as const,
      answers:
        mode === 'null'
          ? null
          : mode === 'option'
            ? { q1: 'q1-o1' }
            : { q1: { text: '保留  原文 📝' } },
    };
    const answer = () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent === (failedRead ? '取消回答' : '提交回答'),
      );
    const verify = () =>
      [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent === '核对原答复',
      );
    try {
      await act(async () => f.root.render(<NativeDesktop />));
      await f.click('Original A');
      if (mode === 'option') {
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
      await f.until(() => answer()?.disabled === false);
      await act(async () => answer()!.click());
      await f.until(() => stateReads > 0);
      await f.until(() => answer()?.disabled === true);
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
      await f.until(() => answer()?.disabled === false);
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
      expect(answer()?.disabled).toBe(true);
      if (mode === 'option') {
        accepted = true;
        await f.refreshFacts();
        await f.until(() => !answer());
        expect(attempts).toHaveLength(2);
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
