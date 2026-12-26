import { expect, test } from 'bun:test';
import type { Message } from '@kite-ai/client';
import { Conversation } from '@kite-ai/ui/desktop';
import { act } from 'react';
import { NativeChildDetail } from '../../src/native-child-detail';
import { desktopTranscript } from '../../src/native-transcript';
import { backgroundItem } from '../background-item.fixture';
import { fixture } from './native-transcript-dom/fixture';

const summary: Message = {
  childBatchSummary: {
    parentRunId: 'dispatch',
    counts: { succeeded: 1, failed: 1, cancelled: 1, outcome_unknown: 1 },
    members: [
      {
        executionId: 'success',
        childSessionId: 'succeeded-child',
        name: 'Alpha',
        outcome: 'succeeded',
        content: 'First result <b>raw text</b>',
        contentTruncated: true,
      },
      {
        executionId: 'unknown',
        childSessionId: 'unknown-child',
        name: 'Beta',
        outcome: 'outcome_unknown',
      },
      {
        executionId: 'stopped',
        childSessionId: 'stopped-child',
        name: 'Gamma',
        outcome: 'cancelled',
        reason: 'child_deadline_exceeded',
      },
      { executionId: 'failed', childSessionId: 'failed-child', name: 'Delta', outcome: 'failed' },
    ],
  },
  id: `child-batch-summary-${'a'.repeat(64)}`,
  sessionId: 's',
  runId: null,
  content: '',
  role: 'system',
  status: 'complete',
  seq: '1',
};

const draw = (messages: Message[]) =>
  desktopTranscript({ messages, runs: [], tools: [], storeId: 'store', sessionId: 's' }).messages;

test('one display-only terminal batch survives repeated and cold reads with no invented Run', async () => {
  const f = fixture();
  const opened: [string, string][] = [];
  try {
    for (const [read, key] of [
      [[summary], 'live'],
      [[summary, structuredClone(summary)], 'live'],
      [[structuredClone(summary)], 'cold'],
    ] as const) {
      const messages = draw([...read]);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({ id: summary.id, role: 'system', settled: true });
      expect(messages[0]?.turnId).toBeUndefined();
      expect(messages[0]?.agentResultOpening).toBeUndefined();
      expect(messages[0]?.finalReply).toBeUndefined();
      await act(async () =>
        f.root.render(
          <Conversation
            key={key}
            selected
            connected
            loading={false}
            traceTurns
            saveReading={() => {}}
            onOpenAgentResultChild={(messageId, executionId) =>
              opened.push([messageId, executionId])
            }
            messages={messages}
          />,
        ),
      );
      const receipts = f.host.querySelectorAll('[data-child-batch-summary]');
      expect(receipts).toHaveLength(1);
      expect(receipts[0]?.textContent).toContain('First result <b>raw text</b>');
      expect(receipts[0]?.querySelector('b')).toBeNull();
      expect(receipts[0]?.textContent).toContain('结果节选');
      expect(receipts[0]?.textContent).toContain('已完成 1 · 失败 1 · 已取消 1 · 结果未知 1');
      expect(receipts[0]?.textContent).toContain('子 Agent 执行超时');
      expect(receipts[0]?.textContent).toContain('未记录失败原因');
      expect(receipts[0]?.textContent).not.toContain('child_deadline_exceeded');
      expect(
        [...f.host.querySelectorAll('[data-child-batch-outcome]')].map((node) =>
          node.getAttribute('data-child-batch-outcome'),
        ),
      ).toEqual(['succeeded', 'outcome_unknown', 'cancelled', 'failed']);
      expect(f.host.querySelector('.agent-turn, [data-final-reply]')).toBeNull();
      expect(
        [...receipts[0]!.querySelectorAll<HTMLButtonElement>('.child-agent-creation-link')].map(
          (button) => [button.getAttribute('aria-label'), button.getAttribute('aria-description')],
        ),
      ).toEqual([
        ['查看子 Agent 详情：Alpha', '已完成'],
        ['查看子 Agent 详情：Beta', '结果未知'],
        ['查看子 Agent 详情：Gamma', '已取消'],
        ['查看子 Agent 详情：Delta', '失败'],
      ]);
      await act(async () =>
        receipts[0]!
          .querySelector<HTMLButtonElement>(
            '[data-child-batch-outcome="outcome_unknown"] .child-agent-creation-link',
          )!
          .click(),
      );
      expect(opened.at(-1)).toEqual([summary.id, 'unknown']);
    }
  } finally {
    await f.close();
  }
});

test('summary is not projected with wrong scope, incomplete facts or an unknown report body', () => {
  for (const message of [
    { ...summary, sessionId: 'other' },
    { ...summary, runId: 'synthetic-run' },
    { ...summary, sourceIds: ['adoptable-source'] },
    { ...summary, role: 'assistant' as const },
    { ...summary, id: 'unverified' },
    {
      ...summary,
      childBatchSummary: {
        ...summary.childBatchSummary!,
        members: summary.childBatchSummary!.members.map((member) =>
          member.outcome === 'outcome_unknown' ? { ...member, content: 'private unknown' } : member,
        ),
      },
    },
  ]) {
    expect(draw([message])).toEqual([]);
  }
});

test('a full batch is not reduced to an excerpt of child statuses', () => {
  const batch = summary.childBatchSummary!;
  const additional = Array.from({ length: 35 }, (_, index) => ({
    executionId: `completed-${index}`,
    childSessionId: `child-${index}`,
    name: `Agent ${index}`,
    outcome: 'succeeded' as const,
  }));
  const [projected] = draw([
    {
      ...summary,
      childBatchSummary: {
        ...batch,
        counts: { ...batch.counts, succeeded: 36 },
        members: [...batch.members, ...additional],
      },
    },
  ]);
  expect(projected?.childBatchSummary?.members).toHaveLength(39);
  expect(projected?.childBatchSummary?.counts.succeeded).toBe(36);
});

test('an ordinary model-summary opening uses the same localized failure reason and existing member link', async () => {
  const f = fixture();
  const opened: [string, string][] = [];
  try {
    await act(async () =>
      f.root.render(
        <Conversation
          selected
          connected
          loading={false}
          traceTurns
          saveReading={() => {}}
          onOpenAgentResultChild={(messageId, executionId) => opened.push([messageId, executionId])}
          messages={[
            {
              id: 'normal-opening',
              role: 'system',
              systemKind: 'agent_result',
              text: '',
              settled: true,
              agentResultOpening: true,
              agentResult: {
                sourceId: 'normal-opening',
                executionId: 'success',
                childSessionId: 'succeeded-child',
                childRunId: 'child-run',
                name: 'Alpha',
                resultRevision: '1',
                outcome: 'succeeded',
                contentComplete: true,
                members: [
                  {
                    identity: 'alpha',
                    executionId: 'success',
                    childSessionId: 'succeeded-child',
                    name: 'Alpha',
                    outcome: 'succeeded',
                  },
                  {
                    identity: 'beta',
                    executionId: 'failed',
                    childSessionId: 'failed-child',
                    name: 'Beta',
                    outcome: 'failed',
                    reason: 'model_context_limit',
                  },
                ],
              },
            },
          ]}
        />,
      ),
    );
    const notice = f.host.querySelector('.agent-result-opening')!;
    expect(notice).not.toBeNull();
    await act(async () =>
      notice.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click(),
    );
    expect(notice.textContent).toContain('达到模型上下文上限');
    expect(notice.textContent).not.toContain('model_context_limit');
    await act(async () =>
      notice.querySelectorAll<HTMLButtonElement>('.child-agent-creation-link')[1]!.click(),
    );
    expect(opened).toEqual([['normal-opening', 'failed']]);
    expect(f.host.querySelector('[data-child-batch-summary]')).toBeNull();
  } finally {
    await f.close();
  }
});

test('child detail reports inability to confirm only for its verified terminal task', async () => {
  const f = fixture();
  const item = backgroundItem(1, true);
  item.execution.status = 'outcome_unknown';
  const child = {
    scope: 'scope',
    sessionId: 'child',
    executionId: item.execution.id,
    loading: false,
    facts: { item, session: item.childSession!, upperSeq: '0', messages: [], modelOutputs: [] },
  };
  const render = (current: typeof child | undefined, executionId = item.execution.id) =>
    act(async () =>
      f.root.render(
        <NativeChildDetail
          child={current}
          generation={1}
          storeId="store"
          sessionId="child"
          executionId={executionId}
          readActive={false}
          onTitleChange={() => {}}
        />,
      ),
    );
  const status = () => f.host.querySelector('.native-child-terminal-status')?.textContent;
  try {
    await render(undefined);
    expect(status()).toBeUndefined();
    await render(child, 'other-execution');
    expect(status()).toBeUndefined();
    await render(child);
    expect(status()).toBe('结果未知');
    expect(item.execution.status).toBe('outcome_unknown');
    await render({
      ...child,
      facts: {
        ...child.facts,
        item: { ...item, execution: { ...item.execution, status: 'running' } },
      },
    });
    expect(status()).toBeUndefined();
  } finally {
    await f.close();
  }
});
