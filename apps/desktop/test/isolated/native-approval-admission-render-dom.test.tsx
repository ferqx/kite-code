import { expect, test } from 'bun:test';
import type { Interaction, Run } from '@kite-ai/client';
import { act } from 'react';
import type { NativeBridge, NativeRequest } from '../../src/native-bridge';
import {
  chatRunConfiguration,
  fixture,
  NativeDesktop,
} from './native-new-conversation-dom/fixture';

test('NativeDesktop original approval admission verification unlocks only the fenced request and never auto-submits', async () => {
  const run = {
    id: 'recovered-run',
    configuration: {
      ...chatRunConfiguration(),
      tools: [{ id: 'web.search', version: '1', extensionId: 'builtin.web-search' }],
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
    definitionId: 'web.search',
    definitionVersion: '1',
    inputDigest: 'digest',
    policyRevision: 'policy',
    requiredRefs: [],
    request: {
      definitionId: 'web.search',
      definitionVersion: '1',
      input: { query: 'original query' },
      options: [
        { optionId: 'once', kind: 'once', presentation: { label: '允许一次', details: [] } },
      ],
    },
    answer: null,
    revision: '3',
    acceptedDecisionRevision: null,
    state: 'pending',
  } as Interaction;
  const f = fixture(true, true, 'accept_edits', {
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
  const bridge = f.dom.window.kiteNative! as NativeBridge;
  const request = bridge.request;
  const answers: Extract<NativeRequest, { method: 'interaction.answer' }>[] = [];
  const reads: Extract<NativeRequest, { method: 'interaction.admission' }>[] = [];
  bridge.request = async (input) => {
    if (input.method === 'interaction.answer') {
      answers.push(input);
      throw Error('lost original IPC response');
    }
    if (input.method === 'interaction.admission') {
      reads.push(input);
      return {
        kind: 'interaction.admission',
        commandId: input.commandId,
        interactionId: input.interactionId,
        revision: input.revision,
        status: 'not_admitted',
      };
    }
    return request(input);
  };
  const approval = () =>
    f.host.querySelector<HTMLButtonElement>('.tool-approval-form button.primary');
  const verify = () =>
    [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === '核对原答复',
    );
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    await f.click('Original A');
    await f.until(() => approval()?.disabled === false);
    await act(async () => approval()!.click());
    await f.until(() => !!verify());
    expect(approval()?.disabled).toBe(true);
    expect(answers).toHaveLength(1);
    const first = answers[0]!;
    expect(first).toMatchObject({
      expectedStoreId: 'store',
      sessionId: 'a',
      interactionId: interaction.id,
      revision: interaction.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    expect(first.commandId).toMatch(/^[0-9a-f-]{36}$/);
    await act(async () => verify()!.click());
    await f.until(() => approval()?.disabled === false);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({
      commandId: first.commandId,
      expectedStoreId: 'store',
      sessionId: 'a',
      interactionId: interaction.id,
      revision: interaction.revision,
    });
    expect(answers).toHaveLength(1);
    await act(async () => approval()!.click());
    expect(answers).toHaveLength(2);
    expect(answers[1]!.commandId).not.toBe(first.commandId);
    expect(approval()?.disabled).toBe(true);
  } finally {
    await f.close();
  }
});
