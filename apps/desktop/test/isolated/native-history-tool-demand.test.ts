import { expect, test } from 'bun:test';
import type { Message } from '@kite-ai/client';
import { historyToolDemand } from '../../src/native-history-tool-demand';
import type { NativeRunFact, NativeToolMessageFact } from '../../src/tool-messages-bridge';

const run: NativeRunFact = {
  id: 'r',
  sessionId: 's',
  originStoreId: 'store',
  status: 'completed',
  isActive: false,
  createdAt: 1,
  finishedAt: 2,
  reason: null,
};
const message = (role: Message['role'], seq: string): Message => ({
  role,
  seq,
  id: `m${seq}`,
  runId: 'r',
  sessionId: 's',
  content: 'text',
  status: 'complete',
});
const history = (name?: string): Message[] => [
  message('user', '1'),
  {
    ...message('assistant', '2'),
    content: '',
    toolCalls: name ? [{ id: 'call', name, arguments: '{}' }] : undefined,
  },
  { ...message('tool', '3'), sourceIds: ['e'], toolCallId: 'call' },
  message('assistant', '4'),
];
const base = {
  sessionId: 's',
  storeId: 'store',
  runs: [run],
  resolvingRuns: false,
  needsShellContext: false,
};
test('only a verified complete run with input and final prose can defer its tool rows', () => {
  const messages = history('files.read');
  expect(historyToolDemand({ ...base, messages }).get('r')).toBe('open');
  expect(historyToolDemand({ ...base, messages: history() }).get('r')).toBe('visible');
  expect(historyToolDemand({ ...base, messages: history(), needsShellContext: true }).size).toBe(0);
  expect(historyToolDemand({ ...base, messages, runs: [], resolvingRuns: true }).get('r')).toBe(
    'run',
  );
  expect(historyToolDemand({ ...base, messages, runs: [] }).size).toBe(0);
  expect(historyToolDemand({ ...base, messages: messages.slice(1) }).size).toBe(0);
  expect(historyToolDemand({ ...base, messages: messages.slice(0, -1) }).size).toBe(0);
  expect(historyToolDemand({ ...base, messages, storeId: 'another' }).size).toBe(0);
  for (const status of ['running', 'failed', 'cancelled', 'interrupted'] as const)
    expect(
      historyToolDemand({
        ...base,
        messages,
        runs: [{ ...run, status, isActive: status === 'running' }],
      }).size,
    ).toBe(0);
});

test('keep actions, standalone cards, unconfirmed results and background shell settlement eager', () => {
  for (const name of [
    'planning.review',
    'files.write',
    'files.edit',
    'task.spawn',
    'image.generate',
    'browser.execute',
    'shell.launch',
    'ask_user',
  ])
    expect(historyToolDemand({ ...base, messages: history(name) }).size).toBe(0);
  const messages = history('shell.execute');
  expect(historyToolDemand({ ...base, messages }).get('r')).toBe('open');
  expect(historyToolDemand({ ...base, messages, needsShellContext: true }).size).toBe(0);
  const fact: NativeToolMessageFact = {
    messageId: 'm3',
    executionId: 'e',
    definitionId: 'shell.execute',
    definitionVersion: '1',
    status: 'succeeded',
    resultRevision: '1',
  };
  for (const overrides of [
    { status: 'outcome_unknown' as const },
    { status: 'failed' as const },
    { shellJobExecutionId: 'job' },
    { executionId: 'wrong' },
    { definitionId: 'planning.review' },
  ])
    expect(
      historyToolDemand({
        ...base,
        messages,
        window: {
          messages,
          tools: [{ ...fact, ...overrides }],
          runs: [run],
          executions: [],
          reviews: [],
        },
      }).size,
    ).toBe(0);
});
