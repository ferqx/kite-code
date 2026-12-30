import { expect, test } from 'bun:test';
import type { Interaction, Message } from '@kite-ai/client';
import { displayText } from '@kite-ai/ui/desktop/messages';
import { nativeAskReplyRows } from '../../src/native-ask-reply-display';
import { desktopMessages } from '../../src/native-presentation';

function message(reply: object): Message {
  return {
    id: 'reply',
    sessionId: 's',
    runId: 'r',
    seq: '3',
    role: 'user',
    status: 'complete',
    inputKind: 'interaction.answer',
    sourceIds: ['command', 'execution'],
    content: JSON.stringify({ kind: 'ask_user.reply', interactionId: 'card', ...reply }),
  };
}

test('renders each question and answer in order without exposing transport data', () => {
  const input = message({
    status: 'answered',
    questions: [
      { questionId: 'q1', question: 'Choose a label?', answer: ['Amber', 'Cobalt'] },
      {
        questionId: 'q2',
        question: '代号：内部使用\n请自拟一个：',
        answer: { text: '纸鸢🪁\nsecond line:' },
      },
    ],
  });
  const before = input.content;
  const { text, askReply } = desktopMessages([input])[0]!;
  expect(askReply).toEqual([
    { question: 'Choose a label?', answer: 'Amber, Cobalt' },
    { question: '代号：内部使用\n请自拟一个', answer: '纸鸢🪁\nsecond line:' },
  ]);
  expect(text).toBe(
    'Choose a label?\nAmber, Cobalt\n\n代号：内部使用\n请自拟一个\n纸鸢🪁\nsecond line:',
  );
  expect(text).not.toContain('interactionId');
  expect(input.content).toBe(before);
  expect(desktopMessages([{ ...input, inputKind: undefined }])[0]!.text).toBe(before);
});

test('shows the exact skipped question only when its saved card matches', () => {
  const input = message({ status: 'declined_to_answer' });
  const card = {
    id: 'card',
    kind: 'question',
    definitionId: 'ask_user',
    sessionId: 's',
    runId: 'r',
    executionId: 'execution',
    state: 'answered',
    answer: { kind: 'question', answers: null },
    request: {
      schema: {
        oneOf: [{ type: 'object', properties: { q1: { title: 'Which label:' } } }, { const: null }],
      },
    },
  } as unknown as Interaction;
  const [row] = nativeAskReplyRows(input, [card])!;
  expect(row).toEqual({ question: 'Which label', answer: displayText('interaction', 'skipped') });
  expect(nativeAskReplyRows(input, [{ ...card, runId: 'other' }])?.[0]?.question).not.toBe(
    'Which label',
  );
  const assistant: Message = {
    ...input,
    id: 'assistant',
    role: 'assistant',
    inputKind: undefined,
    toolCalls: [
      {
        id: 'ask-call',
        name: 'ask_user',
        arguments: JSON.stringify({ questions: [{ question: 'Saved question?' }] }),
      },
    ],
  };
  const receipt: Message = {
    ...input,
    id: 'receipt',
    inputKind: undefined,
    role: 'tool',
    toolCallId: 'ask-call',
    sourceIds: ['execution'],
  };
  expect(nativeAskReplyRows(input, [], [assistant, receipt])?.[0]?.question).toBe(
    'Saved question?',
  );
  expect(
    nativeAskReplyRows(input, [], [assistant, { ...receipt, runId: 'other' }])?.[0]?.question,
  ).not.toBe('Saved question?');
});

test('a later Run displays a skipped reply using the original persisted question and command', () => {
  const input: Message = {
    ...message({
      originRunId: 'original',
      status: 'declined_to_answer',
      questions: [{ questionId: 'q1', question: 'Original question:' }],
    }),
    runId: 'later',
    originCommandId: 'command',
  };
  expect(desktopMessages([input])[0]!.askReply).toEqual([
    { question: 'Original question', answer: displayText('interaction', 'skipped') },
  ]);
  expect(nativeAskReplyRows({ ...input, originCommandId: 'different-command' })).toBeUndefined();
});

test('a sealed answer shows its original question and text without a local receiving Run', () => {
  const sealed: Message = {
    ...message({
      originRunId: 'original',
      status: 'answered',
      questions: [{ questionId: 'q2', question: '说明？', answer: { text: '  原文\n保留  ' } }],
    }),
    sessionId: 'fork',
    runId: null,
    originCommandId: 'command',
    originMessage: { storeId: 'source', sessionId: 's', messageId: 'answer', runId: 'later' },
  };
  expect(desktopMessages([sealed])[0]!.askReply).toEqual([
    { question: '说明？', answer: '  原文\n保留  ' },
  ]);
  expect(nativeAskReplyRows({ ...sealed, runId: 'unexpected' })).toBeUndefined();
  expect(nativeAskReplyRows({ ...sealed, originMessage: undefined })).toBeUndefined();
  expect(nativeAskReplyRows({ ...sealed, sourceIds: ['wrong', 'execution'] })).toBeUndefined();
});

test('late legacy-shaped skip fallback only resolves the original Run in the same session', () => {
  const input: Message = {
    ...message({ originRunId: 'original', status: 'declined_to_answer' }),
    runId: 'later',
    originCommandId: 'command',
  };
  const receipt: Message = {
    ...input,
    id: 'ask-tool',
    runId: 'original',
    role: 'tool',
    toolCallId: 'ask-call',
    sourceIds: ['execution'],
  };
  const assistant: Message = {
    ...receipt,
    id: 'ask-call-message',
    role: 'assistant',
    toolCalls: [
      {
        id: 'ask-call',
        name: 'ask_user',
        arguments: JSON.stringify({ questions: [{ question: 'Original question?' }] }),
      },
    ],
  };
  expect(nativeAskReplyRows(input, [], [assistant, receipt])?.[0]?.question).toBe(
    'Original question?',
  );
  expect(
    nativeAskReplyRows(input, [], [assistant, { ...receipt, runId: 'later' }])?.[0]?.question,
  ).not.toBe('Original question?');
  expect(
    nativeAskReplyRows(input, [], [assistant, { ...receipt, sessionId: 'elsewhere' }])?.[0]
      ?.question,
  ).not.toBe('Original question?');
});
