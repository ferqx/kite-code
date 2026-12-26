import { expect, test } from 'bun:test';
import type { Execution, Message, ModelOutputSnapshot } from '@kite-ai/client';
import {
  Conversation,
  ConversationActivityContext,
  type Message as DesktopMessage,
  MessageContent,
  SessionPage,
  ToolActivity,
} from '@kite-ai/ui/desktop';
import { act, useState } from 'react';
import { nativeToolMessageFact } from '../../../electron/tool-message-fact';
import type { NativeAgentActivity } from '../../../src/native-agent-activity';
import { projectNativeAgentGroups } from '../../../src/native-agent-groups';
import type {
  NativeBridge,
  NativeRequest,
  NativeResult,
  NativeSelection,
} from '../../../src/native-bridge';
import { NativeModelOutputMessage } from '../../../src/native-model-output-message';
import { desktopToolMessage, groupNativeToolMessages } from '../../../src/native-tool-messages';
import { renderNativeToolGroup } from '../../../src/native-tool-renderer';
import { desktopTranscript, useNativeRuns } from '../../../src/native-transcript';
import type { NativeToolMessageFact, NativeToolRunPage } from '../../../src/tool-messages-bridge';
import {
  agentResultMessage,
  fixture,
  message,
  messageBodyText,
  run,
  streamingReveals,
  tool,
} from './fixture';

export function registerToolsTests() {
  test('durable single child result notices stay in order and open the exact child without disclosure', async () => {
    const f = fixture();
    const resultText = '**最新结果 A**\n\n真实内容 雪🙂';
    const deliveredAt = Date.UTC(2026, 10, 16, 2, 3, 4);
    const opened: [string, string][] = [];
    const renderedSources: string[] = [];
    const messages = [
      message('old-final', 'assistant', '1', '原父回复'),
      { ...agentResultMessage('result-a', '2', resultText), createdAt: deliveredAt },
      { ...message('continued-final', 'assistant', '3', '继续父回复'), runId: 'continued' },
      agentResultMessage('result-b', '4', '第二子结果', { contentComplete: false }),
    ];
    const transcript = desktopTranscript({
      messages,
      runs: [run(), run('continued')],
      tools: [],
      storeId: 'store',
      sessionId: 's',
    });
    const render = (key: string) =>
      f.root.render(
        <Conversation
          key={key}
          messages={transcript.messages}
          loading={false}
          selected
          connected
          saveReading={() => {}}
          onOpenAgentResultChild={(messageId, executionId) => opened.push([messageId, executionId])}
          renderMessageContent={(model) => {
            if (model.agentResult) renderedSources.push(model.agentResult.sourceId);
            return <MessageContent text={model.text} />;
          }}
        />,
      );
    try {
      expect(transcript.messages.find((model) => model.id === 'result-a')).toMatchObject({
        role: 'system',
        systemKind: 'agent_result',
        text: resultText,
        createdAtMs: deliveredAt,
        agentResult: agentResultMessage('result-a', '2', '').agentResult,
      });
      for (const id of ['result-a', 'result-b']) {
        const model = transcript.messages.find((entry) => entry.id === id)!;
        expect(model.turnId).toBeUndefined();
        expect(model.finalReply).toBeUndefined();
      }
      await act(async () => render('hot'));
      const result = () => f.host.querySelector('[data-agent-result-source="result-a"]')!;
      const openChild = (element: Element) =>
        element.querySelector<HTMLButtonElement>('button[aria-label^="查看子 Agent 详情"]')!;
      const partial = f.host.querySelector('[data-agent-result-source="result-b"]')!;
      expect(openChild(result()).getAttribute('aria-expanded')).toBeNull();
      expect(openChild(partial).getAttribute('aria-expanded')).toBeNull();
      expect(result().querySelector('.user-message-body')).toBeNull();
      expect(openChild(result()).getAttribute('aria-label')).toBe(
        '查看子 Agent 详情：协作者 result-a',
      );
      expect(result().hasAttribute('data-agent-result-group')).toBe(false);
      expect(result().closest('.agent-turn')).toBeNull();
      expect(f.host.querySelectorAll('.agent-result')).toHaveLength(2);
      expect(
        [...f.host.querySelectorAll('.agent-turn-summary[aria-expanded]')].every(
          (entry) => entry.getAttribute('aria-expanded') === 'false',
        ),
      ).toBe(true);
      const readableOrder = () =>
        [...f.host.querySelectorAll('.agent-turn-final, .agent-result')].map((entry) =>
          entry.classList.contains('agent-result')
            ? openChild(entry).textContent?.replace(/\s*·\s*/, ' · ')
            : messageBodyText(entry),
        );
      expect(readableOrder()).toEqual([
        '原父回复',
        '协作者 result-a · 报告已接收',
        '继续父回复',
        '协作者 result-b · 报告已接收',
      ]);
      await act(async () => openChild(result()).click());
      await act(async () => openChild(partial).click());
      expect(opened).toEqual([
        ['result-a', 'carrier-result-a'],
        ['result-b', 'carrier-result-b'],
      ]);
      expect(f.host.querySelector('.agent-result-details, .agent-result .message-copy')).toBeNull();
      expect(renderedSources).toEqual([]);
      const originalNode = result();
      await act(async () => render('hot'));
      expect(result()).toBe(originalNode);
      expect(openChild(result()).getAttribute('aria-expanded')).toBeNull();
      expect(f.host.querySelectorAll('.agent-result')).toHaveLength(2);
      await act(async () => render('cold'));
      expect(result().closest('.agent-turn')).toBeNull();
      expect(openChild(result()).getAttribute('aria-expanded')).toBeNull();
      expect(result().querySelector('.agent-result-details')).toBeNull();
      expect(f.host.querySelectorAll('.agent-result')).toHaveLength(2);
      expect(readableOrder()[0]).toBe('原父回复');
      expect(readableOrder()[2]).toBe('继续父回复');
      await act(async () => openChild(result()).click());
      expect(opened.at(-1)).toEqual(['result-a', 'carrier-result-a']);
      expect(renderedSources).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test('child return outcomes retain failure, cancellation and unknown facts without a success label', async () => {
    const f = fixture();
    const opened: [string, string][] = [];
    try {
      for (const [outcome, label] of [
        ['failed', '失败 · 报告已接收'],
        ['cancelled', '已取消 · 报告已接收'],
        ['outcome_unknown', '结果未知'],
      ] as const) {
        opened.length = 0;
        const transcript = desktopTranscript({
          messages: [agentResultMessage('outcome-result', '1', '实际结果', { outcome })],
          runs: [],
          tools: [],
          storeId: 'store',
          sessionId: 's',
        });
        await act(async () =>
          f.root.render(
            <Conversation
              key={outcome}
              messages={transcript.messages}
              loading={false}
              selected
              connected
              saveReading={() => {}}
              onOpenAgentResultChild={(messageId, executionId) =>
                opened.push([messageId, executionId])
              }
            />,
          ),
        );
        const result = f.host.querySelector('.agent-result')!;
        const child = result.querySelector<HTMLButtonElement>(
          'button[aria-label="查看子 Agent 详情：协作者 outcome-result"]',
        )!;
        expect(child.querySelector('.tool-agent-name')?.textContent).toBe('协作者 outcome-result');
        expect(child.querySelector('.tool-agent-operation')?.textContent).toBe(label);
        expect(child.getAttribute('aria-expanded')).toBeNull();
        expect(result.getAttribute('data-agent-result-outcome')).toBe(outcome);
        expect(result.textContent).not.toContain('实际结果');
        await act(async () => child.click());
        expect(opened).toEqual([['outcome-result', 'carrier-outcome-result']]);
        expect(result.textContent).not.toContain('实际结果');
        expect(result.closest('.agent-turn')).toBeNull();
      }
    } finally {
      await f.close();
    }
  });

  test('a grouped result keeps one foldable header and opens repeated child work by exact carrier', async () => {
    const f = fixture();
    const original = agentResultMessage('grouped-result', '1', '**原始委派报告**', {
      name: '项目入口',
    });
    const result = original.agentResult;
    const sibling = {
      identity: JSON.stringify(['store', 'child-review']),
      executionId: 'carrier-review',
      childSessionId: 'child-review',
      name: '核心架构',
      outcome: 'failed',
    } as const;
    const repeated = {
      ...sibling,
      executionId: 'carrier-follow-up',
      outcome: 'cancelled',
    } as const;
    const grouped: DesktopMessage = {
      ...desktopTranscript({
        messages: [original],
        runs: [],
        tools: [],
        storeId: 'store',
        sessionId: 's',
      }).messages[0]!,
      agentResult: {
        ...result,
        members: [
          {
            identity: JSON.stringify(['store', result.childSessionId]),
            executionId: result.executionId,
            childSessionId: result.childSessionId,
            name: result.name,
            outcome: result.outcome,
          },
          sibling,
          repeated,
        ],
      },
    };
    const opened: [string, string][] = [];
    const render = (key: string) =>
      f.root.render(
        <Conversation
          key={key}
          messages={[grouped]}
          loading={false}
          selected
          connected
          saveReading={() => {}}
          onOpenAgentResultChild={(messageId, executionId) => opened.push([messageId, executionId])}
        />,
      );
    try {
      await act(async () => render('hot'));
      const card = f.host.querySelector('[data-agent-result-source="grouped-result"]')!;
      const header = card.querySelector<HTMLButtonElement>(':scope > button')!;
      expect(card.getAttribute('aria-label')).toBe(
        '项目入口、核心架构 #1、核心架构 #2 · 报告已接收',
      );
      expect(card.getAttribute('data-agent-result-group')).toBe('true');
      expect(header.querySelectorAll('.child-agent-creation-icons [data-child-icon]')).toHaveLength(
        3,
      );
      expect(header.getAttribute('aria-expanded')).toBe('false');
      expect(card.querySelector('.conversation-trace-steps')).toBeNull();
      await act(async () => header.click());

      const originalChild = card.querySelector<HTMLButtonElement>(
        'button[aria-label="查看子 Agent 详情：项目入口"]',
      )!;
      const child = card.querySelector<HTMLButtonElement>(
        'button[aria-label="查看子 Agent 详情：核心架构 #1"]',
      )!;
      const repeatedChild = card.querySelector<HTMLButtonElement>(
        'button[aria-label="查看子 Agent 详情：核心架构 #2"]',
      )!;
      expect(originalChild.querySelector('.tool-agent-operation')?.textContent).toBe('已完成');
      expect(child.querySelector('.tool-agent-operation')?.textContent).toBe('失败');
      expect(repeatedChild.querySelector('.tool-agent-operation')?.textContent).toBe('已取消');
      expect(originalChild.getAttribute('aria-expanded')).toBeNull();
      expect(child.getAttribute('aria-expanded')).toBeNull();
      const appearance = (entry: Element | null) => [
        entry?.getAttribute('data-child-icon'),
        entry?.getAttribute('data-child-color'),
      ];
      const icons = header.querySelectorAll('[data-child-icon]');
      expect(appearance(originalChild.querySelector('[data-child-icon]'))).toEqual(
        appearance(icons[0]!),
      );
      expect(appearance(child.querySelector('[data-child-icon]'))).toEqual(appearance(icons[1]!));
      expect(appearance(repeatedChild.querySelector('[data-child-icon]'))).toEqual(
        appearance(icons[2]!),
      );
      expect(card.querySelector('.agent-result-details')).toBeNull();
      await act(async () => child.click());
      expect(opened).toEqual([['grouped-result', sibling.executionId]]);
      expect(card.querySelector('.agent-result-details')).toBeNull();
      await act(async () => originalChild.click());
      await act(async () => repeatedChild.click());
      expect(opened).toEqual([
        ['grouped-result', sibling.executionId],
        ['grouped-result', result.executionId],
        ['grouped-result', repeated.executionId],
      ]);
      expect(card.querySelector('.agent-result-details')).toBeNull();
      expect(card.textContent).not.toContain('原始委派报告');

      await act(async () => render('hot'));
      expect(f.host.querySelector('.agent-result')).toBe(card);
      expect(header.getAttribute('aria-expanded')).toBe('true');
      expect(originalChild.getAttribute('aria-expanded')).toBeNull();
      await act(async () => render('cold'));
      expect(f.host.querySelector('.agent-result > button')?.getAttribute('aria-expanded')).toBe(
        'false',
      );
      expect(f.host.querySelector('.agent-result-details')).toBeNull();
    } finally {
      await f.close();
    }
  });

  test('dispatch outcomes update the original open group before a separate receipt appears', async () => {
    const f = fixture();
    const opened: string[] = [];
    const names = ['项目入口', '核心架构', '客户端测试', '仓库状态'];
    const facts: NativeToolMessageFact[] = names.map((_, index) => ({
      ...tool(`spawn-${index}`),
      definitionId: 'task.spawn',
      definitionVersion: '1',
    }));
    const byMessage = new Map(facts.map((fact) => [fact.messageId, fact]));
    const tools = facts.map((fact) => ({
      ...desktopToolMessage(fact, fact.messageId, ''),
      turnId: 'original',
    }));
    type WorkStatus = NonNullable<NativeAgentActivity['childAgent']['workStatus']>;
    const render = (
      statuses: readonly WorkStatus[],
      { received = false, active = false, view = 'live', verified = true } = {},
    ) => {
      const activities = new Map(
        facts.map(({ messageId, executionId }, index) => [
          messageId,
          {
            sourceTool: { id: executionId, definitionId: 'task.spawn', definitionVersion: '1' },
            parentRunId: 'original',
            executionId: `carrier-${index}`,
            sessionId: `child-${index}`,
            parentSessionId: 's',
            storeId: 'store',
            started: statuses[index] !== 'planned',
            childAgent: {
              identity: `child-${index}`,
              name: names[index]!,
              workStatus: statuses[index]!,
            },
          } satisfies NativeAgentActivity,
        ]),
      );
      const progress: DesktopMessage = {
        id: 'progress',
        role: 'assistant',
        text: '已委派，稍后汇总。',
        settled: true,
        finalReply: true,
        turnId: 'original',
      };
      const grouped = projectNativeAgentGroups(active ? tools : [...tools, progress], {
        factFor: (row) => byMessage.get(row.id),
        activityFor: (row) => (verified ? activities.get(row.id) : undefined),
        messageFor: () => undefined,
        liveWaitTargets: new Map(),
      });
      const receipts: DesktopMessage[] = received
        ? [
            {
              id: 'receipt',
              role: 'system',
              systemKind: 'agent_result',
              turnId: 'wake',
              turnContinuationOf: 'original',
              text: '',
              settled: true,
              agentResult: {
                sourceId: 'receipt',
                executionId: 'carrier-0',
                resultRevision: '1',
                childSessionId: 'child-0',
                childRunId: 'run-0',
                name: names[0]!,
                outcome: 'succeeded',
                contentComplete: true,
                members: (['succeeded', 'failed', 'cancelled', 'succeeded'] as const).map(
                  (outcome, index) => ({
                    identity: `child-${index}`,
                    executionId: `carrier-${index}`,
                    childSessionId: `child-${index}`,
                    name: names[index]!,
                    outcome,
                  }),
                ),
              },
            },
          ]
        : [];
      return act(async () =>
        f.root.render(
          <Conversation
            key={view}
            traceTurns
            selected
            connected
            loading={false}
            messages={[...grouped.messages, ...receipts]}
            turnActivity={
              active
                ? { turnId: 'original', status: 'running' }
                : received
                  ? { turnId: 'wake', status: 'running' }
                  : undefined
            }
            saveReading={() => {}}
            onOpenAgentResultChild={(_, executionId) => opened.push(executionId)}
            renderToolActivity={(group, controls) =>
              renderNativeToolGroup(group, controls, {
                tools: facts,
                retainedFact: () => undefined,
                liveTools: [],
                agentGroups: grouped.creationGroups,
                executionUnconfirmed: false,
                observationUnavailable: false,
                diagnostics: false,
                renderOriginal: () => null,
                agentProps: ({ id }) => {
                  const activity = activities.get(id);
                  if (!activity) return {};
                  return {
                    childAgent: activity.childAgent,
                    childDetail: { label: activity.childAgent.name, onOpen: () => undefined },
                  };
                },
              })
            }
          />,
        ),
      );
    };
    const findCreation = () => f.host.querySelector<HTMLElement>('.child-agent-creation-group')!;
    const findReceipt = () => f.host.querySelector<HTMLElement>('.agent-result-group');
    try {
      await render(['planned', 'planned', 'planned', 'planned'], { active: true });
      const creation = findCreation();
      const trigger = creation.querySelector('button')!;
      expect(trigger.getAttribute('aria-label')).toBe(`${names.join('、')} 排队中`);
      await render(['dispatching', 'running', 'running', 'running']);
      expect(findCreation()).toBe(creation);
      expect(trigger.getAttribute('aria-label')).toBe(`${names.join('、')} 工作中`);
      await act(async () => trigger.click());
      const focused = creation.querySelector<HTMLButtonElement>('button[title="仓库状态"]')!;
      focused.focus();

      await render(['succeeded', 'failed', 'running', 'running']);
      expect(findCreation()).toBe(creation);
      expect(f.dom.window.document.activeElement).toBe(focused);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(trigger.getAttribute('aria-label')).toBe(
        '项目入口 已完成 · 客户端测试、仓库状态 工作中 · 核心架构 失败',
      );
      expect(findReceipt()).toBeNull();

      await render(['succeeded', 'failed', 'cancelled', 'outcome_unknown']);
      expect(findCreation()).toBe(creation);
      expect(f.dom.window.document.activeElement).toBe(focused);
      expect(trigger.getAttribute('aria-label')).toBe(
        '项目入口 已完成 · 核心架构 失败 · 客户端测试 已取消 · 仓库状态 结果未知',
      );
      expect(focused.querySelector('.tool-agent-operation')?.textContent).toBe('结果未知');
      expect(findReceipt()).toBeNull();

      const terminal = ['succeeded', 'failed', 'cancelled', 'succeeded'] as const;
      await render(terminal, { received: true });
      expect(findCreation()).toBe(creation);
      expect(f.dom.window.document.activeElement).toBe(focused);
      const receipt = findReceipt()!;
      expect(receipt.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
      expect(receipt.getAttribute('aria-label')).toBe(`${names.join('、')} · 报告已接收`);
      await act(async () => receipt.querySelector('button')!.click());
      await act(async () =>
        receipt.querySelector<HTMLButtonElement>('button[title="核心架构"]')!.click(),
      );
      expect(opened).toEqual(['carrier-1']);

      await render(terminal, { received: true, view: 'cold-settled' });
      expect(findCreation()).toBeNull();
      expect(f.host.querySelectorAll('.agent-result-group')).toHaveLength(1);
      expect(findReceipt()?.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');

      const pending = { view: 'cold-pending' };
      await render(['succeeded', 'failed', 'running', 'planned'], { ...pending, verified: false });
      expect(findCreation()).toBeNull();
      await render(['succeeded', 'failed', 'running', 'planned'], pending);
      expect(findCreation().querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
      expect(findReceipt()).toBeNull();
      const process = f.host.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
      expect(process.getAttribute('aria-expanded')).toBe('true');
      await act(async () => process.click());
      await render(['succeeded', 'failed', 'cancelled', 'running'], pending);
      expect(process.getAttribute('aria-expanded')).toBe('false');
      expect(findReceipt()).toBeNull();
    } finally {
      await f.close();
    }
  });

  test('a host-confirmed standalone message preserves process boundaries and one final timing label', async () => {
    const f = fixture();
    const opened: [string, string][] = [];
    // Presentation-only boundary fixture. Store, rather than the current Run's
    // activity in this renderer, decides whether an intake qualifies for a result notice.
    const messages = [
      message('before-child', 'assistant', '1', '父处理中'),
      agentResultMessage('during-run', '2', '子 Agent 的实际结果'),
      message('after-child', 'assistant', '3', '父继续处理'),
    ];
    const render = (active: boolean) => {
      const transcript = desktopTranscript({
        messages,
        runs: [
          {
            ...run(),
            status: active ? 'running' : 'completed',
            isActive: active,
            finishedAt: active ? null : 3000,
          },
        ],
        tools: [],
        storeId: 'store',
        sessionId: 's',
      });
      f.root.render(
        <Conversation
          messages={transcript.messages}
          turnActivity={transcript.turnActivity}
          loading={false}
          selected
          connected
          saveReading={() => {}}
          onOpenAgentResultChild={(messageId, executionId) => opened.push([messageId, executionId])}
        />,
      );
    };
    try {
      await act(async () => render(true));
      expect(f.host.querySelectorAll('.agent-turn')).toHaveLength(2);
      const result = () => f.host.querySelector('[data-agent-result-source="during-run"]')!;
      expect(result().closest('.agent-turn')).toBeNull();
      expect(
        [...f.host.querySelectorAll('.agent-turn, .agent-result')].map((entry) =>
          entry.classList.contains('agent-result') ? 'agent-result' : 'agent-turn',
        ),
      ).toEqual(['agent-turn', 'agent-result', 'agent-turn']);
      expect(f.host.querySelector('.response-status')).toBeNull();
      expect(
        [...f.host.querySelectorAll('.agent-turn-status-label')].map((entry) => entry.textContent),
      ).toEqual(['处理过程', '进行中']);
      await act(async () => render(false));
      expect(result().textContent).not.toContain('子 Agent 的实际结果');
      const child = result().querySelector<HTMLButtonElement>(
        'button[aria-label="查看子 Agent 详情：协作者 during-run"]',
      )!;
      expect(child.getAttribute('aria-expanded')).toBeNull();
      await act(async () => child.click());
      expect(opened).toEqual([['during-run', 'carrier-during-run']]);
      expect(result().textContent).not.toContain('子 Agent 的实际结果');
      expect(result().closest('.agent-turn')).toBeNull();
      expect(f.host.querySelectorAll('.agent-result')).toHaveLength(1);
      expect(f.host.querySelectorAll('.response-status')).toHaveLength(0);
      expect(f.host.querySelectorAll('[data-final-reply="true"]')).toHaveLength(1);
      const final = f.host.querySelector('[data-final-reply="true"]')!;
      expect(messageBodyText(final)).toBe('父继续处理');
      expect(final.querySelector('.message-time')?.textContent).toBe('时间未知');
      expect(
        [...f.host.querySelectorAll('.agent-turn-status-label')].map((entry) => entry.textContent),
      ).toEqual(['处理过程', '用时 2 秒']);
      expect(
        [...f.host.querySelectorAll('.agent-turn-summary[aria-expanded]')].every(
          (entry) => entry.getAttribute('aria-expanded') === 'false',
        ),
      ).toBe(true);
    } finally {
      await f.close();
    }
  });

  test.each([
    'original',
    'fork',
  ] as const)('the %s final reply copies only the verified original text', async (kind) => {
    const f = fixture(),
      copied: string[] = [],
      content = '完整最终正文 雪🙂\r\nEND',
      contentBytes = String(new TextEncoder().encode(content).length);
    const sessionId = kind === 'fork' ? 'fork' : 's';
    const final: Message = {
      ...message('final', 'assistant', '2', 'PREVIEW'),
      sessionId,
      ...(kind === 'fork' && {
        runId: null,
        originMessage: {
          storeId: 'restored-origin',
          sessionId: 's',
          runId: 'r',
          messageId: 'original-final',
          completedReply: true as const,
        },
      }),
      outputBody: {
        kind: 'model_output',
        executionId: 'model',
        complete: true,
        contentBytes,
        reasoningBytes: '0',
        toolCallCount: 0,
      },
    };
    // This is the UI reader boundary fixture; real SHA/EOF verification remains in the Native port and window tests.
    const snapshot: ModelOutputSnapshot = {
      storeId: 'store',
      sessionId: 's',
      rootSessionId: 's',
      runId: 'r',
      executionId: 'model',
      originCommandId: 'c',
      rootWorkCommandId: 'c',
      rootWorkSeq: '1',
      attempt: 1,
      status: 'succeeded',
      bodyHash: 'a'.repeat(64),
      bodyBytes: '1',
      contentBytes,
      reasoningBytes: '0',
      snapshotCursor: '1',
      output: { content, reasoning: '', toolCalls: [], complete: true },
    };
    let reads = 0;
    let completeRead!: (value: ModelOutputSnapshot) => void;
    function Harness({ paused = false }: { paused?: boolean }) {
      const [full, setFull] = useState<string>();
      const transcript = desktopTranscript({
        messages: [{ ...message('u', 'user', '1', 'user'), sessionId }, final],
        runs: kind === 'fork' ? [] : [run()],
        tools: [],
        storeId: 'store',
        sessionId,
        traceTurns: true,
        fullReply: () => full,
      });
      return (
        <SessionPage
          workspaces={[]}
          sessionLabel="body"
          readingKey={sessionId}
          loading={false}
          connected
          connectionLabel="local"
          actions={{}}
          messages={transcript.messages}
          traceTurns
          writeClipboardText={async (text) => {
            copied.push(text);
          }}
          renderMessageContent={(model) =>
            model.id === 'final' ? (
              <NativeModelOutputMessage
                message={final}
                storeId="store"
                canReadRestoredOrigin
                suspended={paused}
                onContent={setFull}
                onRead={() => {
                  reads++;
                  return new Promise((resolve) => {
                    completeRead = resolve;
                  });
                }}
              />
            ) : (
              <MessageContent text={model.text} />
            )
          }
        />
      );
    }
    try {
      await act(async () => f.root.render(<Harness />));
      const copy = f.host.querySelector<HTMLButtonElement>('[aria-label="复制本轮Agent回复"]')!;
      expect(copy.closest('footer')?.querySelector('.message-time')).not.toBeNull();
      await act(async () => copy.click());
      expect(copied).toEqual(['']);
      expect(reads).toBe(1);
      expect(f.host.querySelector('.model-output-message > button')).toBeNull();
      expect(f.host.querySelector('.model-output-message > p')).toBeNull();
      await act(async () => completeRead(snapshot));
      expect(f.host.textContent).toContain('END');
      expect(f.host.querySelector('[data-message-id="final"] .message-copy') === copy).toBe(true);
      await act(async () => copy.click());
      expect(copied).toEqual(['', content]);
      await act(async () => f.root.render(<Harness paused />));
      expect(f.host.querySelector('[data-message-id="final"] .message-copy') === copy).toBe(true);
      expect(f.host.textContent).toContain('PREVIEW');
      await act(async () => copy.click());
      expect(copied).toEqual(['', content, '']);
      expect(reads).toBe(1);
    } finally {
      await f.close();
    }
  });

  test('an empty tool-first preview with nonzero body bytes retains its actual Native body reader and prose boundary', async () => {
    const f = fixture();
    const content = '确实存在的已保存正文，空预览仍必须读取并显示。';
    const contentBytes = String(new TextEncoder().encode(content).length);
    let reads = 0;
    try {
      for (const complete of [false, true]) {
        const original: Message = {
          ...message('nonzero-body', 'assistant', '2', complete ? '真实正文预览' : ''),
          status: complete ? 'complete' : 'incomplete',
          firstOutput: 'tool_calls',
          sourceIds: ['body-model'],
          outputBody: {
            kind: 'model_output',
            executionId: 'body-model',
            complete,
            contentBytes,
            reasoningBytes: '0',
            toolCallCount: complete ? 1 : 0,
          },
        };
        const transcript = desktopTranscript({
          messages: [
            { ...message('a', 'tool', '1', 'receipt a'), sourceIds: ['e-a'] },
            original,
            { ...message('b', 'tool', '3', 'receipt b'), sourceIds: ['e-b'] },
          ],
          runs: [{ ...run(), status: 'running', isActive: true, finishedAt: null }],
          tools: [tool('a'), tool('b')],
          storeId: 'store',
          sessionId: 's',
        });
        expect(transcript.messages.find((entry) => entry.id === original.id)).toMatchObject({
          role: 'assistant',
          text: complete ? '真实正文预览' : '',
          settled: complete,
        });
        expect(
          transcript.messages.find((entry) => entry.id === original.id)?.presentation,
        ).not.toBe('hidden');
        if (complete) {
          // Classification alone must never claim a nonzero body is tool-only.
          // An empty final preview does not acquire new body-reader admission.
          const emptyPreview = desktopTranscript({
            messages: [{ ...original, content: '' }],
            runs: [run()],
            tools: [],
            storeId: 'store',
            sessionId: 's',
          });
          expect(emptyPreview.messages[0]?.presentation).not.toBe('hidden');
        }
        const snapshot: ModelOutputSnapshot = {
          storeId: 'store',
          sessionId: 's',
          rootSessionId: 's',
          runId: 'r',
          executionId: 'body-model',
          originCommandId: 'c',
          rootWorkCommandId: 'c',
          rootWorkSeq: '1',
          attempt: 1,
          status: complete ? 'succeeded' : 'running',
          bodyHash: 'a'.repeat(64),
          bodyBytes: '1',
          contentBytes,
          reasoningBytes: '0',
          snapshotCursor: '1',
          output: {
            content,
            reasoning: '',
            toolCalls: complete ? [{ id: 'call-other', name: 'files.read', arguments: '{}' }] : [],
            complete,
          },
        };
        let release!: (value: ModelOutputSnapshot) => void;
        await act(async () =>
          f.root.render(
            <Conversation
              messages={groupNativeToolMessages(transcript.messages)}
              turnActivity={transcript.turnActivity}
              loading={false}
              selected
              connected
              saveReading={() => {}}
              renderMessageContent={(model) =>
                model.id === original.id ? (
                  <NativeModelOutputMessage
                    message={original}
                    storeId="store"
                    onRead={() => {
                      reads++;
                      return new Promise((resolve) => {
                        release = resolve;
                      });
                    }}
                  />
                ) : (
                  <MessageContent text={model.text} />
                )
              }
            />,
          ),
        );
        expect(reads).toBe(complete ? 2 : 1);
        const reader = f.host.querySelector('.model-output-message');
        expect(reader).not.toBeNull();
        expect(f.host.querySelectorAll('.tool-activity-aggregate')).toHaveLength(2);
        await act(async () => release(snapshot));
        expect(f.host.querySelector('.model-output-message')).toBe(reader);
        expect(reader?.textContent).toContain(content);
        expect(f.host.querySelectorAll('.tool-activity-aggregate')).toHaveLength(2);
      }
    } finally {
      await f.close();
    }
  });

  test('pausing the previous page keeps its live prefix without reading more, and a new owner drops it', async () => {
    const f = fixture();
    const pending = Promise.withResolvers<NativeResult>();
    const original = {
      ...message('stream', 'assistant', '2', 'base'),
      status: 'incomplete' as const,
    };
    const offsets: number[] = [];
    const bridge: Pick<NativeBridge, 'request'> = {
      async request(input) {
        if (input.method !== 'reply.preview') throw Error('unexpected request');
        offsets.push(input.offset);
        if (input.offset === 0) return { kind: 'reply.preview', done: false, text: 'base live' };
        return pending.promise;
      },
    };
    const render = (readActive: boolean, viewSelection = 1) =>
      act(async () => {
        f.root.render(
          <ConversationActivityContext value={{ readActive, resume: 0 }}>
            <NativeModelOutputMessage
              message={original}
              storeId="store"
              replyPreview={{
                bridge,
                scope: {
                  generation: 1,
                  viewSelection,
                  historyEpoch: 0,
                  expectedStoreId: 'store',
                  sessionId: 's',
                  messageId: 'stream',
                  executionId: 'model',
                  runId: 'r',
                },
              }}
            />
          </ConversationActivityContext>,
        );
      });
    try {
      await render(true);
      await act(async () => {
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      });
      expect(f.host.textContent).toContain('base live');
      await render(false);
      expect(f.host.textContent).toContain('base live');
      await act(async () => pending.resolve({ kind: 'reply.preview', done: false, text: ' late' }));
      expect(f.host.textContent).not.toContain('late');
      expect(offsets).toEqual([0, 9]);
      await render(false, 2);
      expect(f.host.textContent).not.toContain('base live');
      expect(offsets).toEqual([0, 9]);
    } finally {
      await f.close();
    }
  });

  test('Native reveals live preview appends but an explicit incomplete full-body read stays static', async () => {
    const f = fixture();
    const reveals = streamingReveals(f.dom);
    const content = '原预览，流式新增，显式读取的完整已保存前缀';
    const contentBytes = String(new TextEncoder().encode(content).length);
    let preview: Message = {
      ...message('stream', 'assistant', '2', '原预览'),
      status: 'incomplete',
      outputBody: {
        kind: 'model_output',
        executionId: 'model',
        complete: false,
        contentBytes,
        reasoningBytes: '0',
        toolCallCount: 0,
      },
    };
    const snapshot: ModelOutputSnapshot = {
      storeId: 'store',
      sessionId: 's',
      rootSessionId: 's',
      runId: 'r',
      executionId: 'model',
      originCommandId: 'c',
      rootWorkCommandId: 'c',
      rootWorkSeq: '1',
      attempt: 1,
      status: 'cancelled',
      bodyHash: 'a'.repeat(64),
      bodyBytes: '1',
      contentBytes,
      reasoningBytes: '0',
      snapshotCursor: '1',
      output: { content, reasoning: '', toolCalls: [], complete: false },
    };
    const render = () =>
      act(async () =>
        f.root.render(
          <NativeModelOutputMessage
            message={preview}
            storeId="store"
            autoRead={false}
            onRead={async () => snapshot}
          />,
        ),
      );
    try {
      await render();
      expect(reveals).toEqual([]);
      preview = { ...preview, content: '原预览，流式新增' };
      await render();
      expect(reveals).toEqual([...'，流式新增']);
      const read = [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.textContent === '查看完整回复',
      )!;
      await act(async () => read.click());
      expect(f.host.querySelector('.typeset-chat')?.textContent).toBe(content);
      expect(reveals).toEqual([...'，流式新增']);
      const close = [...f.host.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.textContent === '收起完整回复',
      )!;
      await act(async () => close.click());
      expect(f.host.querySelector('.typeset-chat')?.textContent).toBe(preview.content);
      expect(reveals).toEqual([...'，流式新增']);
    } finally {
      await f.close();
    }
  });

  test('Native automatic body fills stay static initially, retain verified text during the next read and reveal only new graphemes', async () => {
    const f = fixture(),
      reveals = streamingReveals(f.dom),
      copied: (string | undefined)[] = [];
    const first = '原预览，已经保存的完整前缀';
    const bytes = (text: string) => String(new TextEncoder().encode(text).length);
    let preview: Message = {
      ...message('stream-auto', 'assistant', '2', '原预览'),
      status: 'incomplete',
      outputBody: {
        kind: 'model_output',
        executionId: 'model',
        complete: false,
        contentBytes: bytes(first),
        reasoningBytes: '0',
        toolCallCount: 0,
      },
    };
    const snapshot = (text: string, cursor: string): ModelOutputSnapshot => ({
      storeId: 'store',
      sessionId: 's',
      rootSessionId: 's',
      runId: 'r',
      executionId: 'model',
      originCommandId: 'c',
      rootWorkCommandId: 'c',
      rootWorkSeq: '1',
      attempt: 1,
      status: 'running',
      bodyHash: 'a'.repeat(64),
      bodyBytes: '1',
      contentBytes: bytes(text),
      reasoningBytes: '0',
      snapshotCursor: cursor,
      output: { content: text, reasoning: '', toolCalls: [], complete: false },
    });
    let verified: ModelOutputSnapshot | undefined;
    const render = () =>
      act(async () =>
        f.root.render(
          <NativeModelOutputMessage
            message={preview}
            storeId="store"
            verifiedSnapshot={verified}
            onContent={(content) => copied.push(content)}
          />,
        ),
      );
    try {
      await render();
      verified = snapshot(first, '1');
      await render();
      expect(f.host.querySelector('.typeset-chat')?.textContent).toBe(first);
      expect(reveals).toEqual([]);
      const paragraph = f.host.querySelector('.typeset-chat p');
      const second = `${first}，又新增🙂`;
      preview = { ...preview, outputBody: { ...preview.outputBody!, contentBytes: bytes(second) } };
      verified = undefined;
      await render();
      expect(f.host.querySelector('.typeset-chat')?.textContent).toBe(first);
      expect(f.host.querySelector('.typeset-chat p')).toBe(paragraph);
      expect(copied.at(-1)).toBeUndefined();
      expect(reveals).toEqual([]);
      verified = snapshot(second, '2');
      await render();
      expect(f.host.querySelector('.typeset-chat')?.textContent).toBe(second);
      expect(reveals).toEqual([...'，又新增🙂']);
      expect(copied.at(-1)).toBe(second);
      const third = `${second}末批`;
      preview = {
        ...preview,
        content: third,
        outputBody: { ...preview.outputBody!, contentBytes: bytes(third) },
      };
      verified = undefined;
      await render();
      expect(reveals).toEqual([...'，又新增🙂末批']);
      verified = snapshot(third, '3');
      await render();
      expect(reveals).toEqual([...'，又新增🙂末批']);
      preview = { ...preview, id: 'different-message', outputBody: undefined };
      verified = undefined;
      await render();
      expect(reveals).toEqual([...'，又新增🙂末批']);
    } finally {
      await f.close();
    }
  });

  test('all historical Run batches stay in the selected read scope; late metadata only closes its own read and cannot replace the next Session', async () => {
    const f = fixture(),
      requests: NativeRequest[] = [];
    const selected = (id: string, viewSelection: number) =>
      ({
        storeId: 'store',
        viewSelection,
        viewGeneration: 1,
        session: { id, workspaceId: 'w' },
        runs: [],
        executions: [],
      }) as unknown as NativeSelection;
    const messages = (id: string, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        ...message(`m-${id}-${i}`, 'user', String(i + 1), 'original'),
        sessionId: id,
        runId: `r-${i}`,
      }));
    let release!: (value: NativeToolRunPage) => void,
      held: Extract<NativeRequest, { method: 'toolMessages.runs' }> | undefined;
    const page = (
      request: Extract<NativeRequest, { method: 'toolMessages.runs' }>,
      id: string,
    ): NativeToolRunPage => ({
      kind: 'toolMessages.runs',
      readId: request.readId,
      scope: {
        generation: 1,
        viewSelection: request.viewSelection,
        historyEpoch: 0,
        storeId: 'store',
        sessionId: id,
        workspaceId: 'w',
      },
      runs: request.messageIds.map((value) => run(`r-${value.split('-').at(-1)}`, id)),
    });
    const bridge: NativeBridge = {
      watch: () => () => {},
      request: async (request) => {
        requests.push(request);
        if (request.method !== 'toolMessages.runs') return null;
        if (request.viewSelection === 3 && request.messageIds.length < 32)
          throw Error('historical_batch_unavailable');
        if (
          request.viewSelection === 4 ||
          (request.viewSelection === 2 && request.messageIds.length < 32)
        ) {
          held = request;
          return new Promise<NativeToolRunPage>((resolve) => {
            release = resolve;
          });
        }
        return page(request, request.viewSelection === 5 ? 'b' : 'a');
      },
    };
    function Harness({ id, view, count }: { id: string; view: number; count: number }) {
      const facts = useNativeRuns({
        bridge,
        generation: 1,
        selection: selected(id, view),
        historyEpoch: 0,
        messages: messages(id, count),
        observationRevision: 1,
      });
      return (
        <pre data-run-read-unavailable={facts.error ? 'true' : undefined}>
          {JSON.stringify(facts.runs.map((value) => [value.sessionId, value.id]))}
        </pre>
      );
    }
    try {
      await act(async () => f.root.render(<Harness id="a" view={2} count={40} />));
      expect(
        requests
          .filter((request) => request.method === 'toolMessages.runs')
          .map((request) => request.messageIds.length),
      ).toEqual([32, 8]);
      expect(JSON.parse(f.host.textContent!)).toEqual([]);
      await act(async () => release(page(held!, 'a')));
      expect(JSON.parse(f.host.textContent!)).toHaveLength(40);
      await act(async () => f.root.render(<Harness id="a" view={3} count={40} />));
      expect(JSON.parse(f.host.textContent!)).toHaveLength(32);
      expect(f.host.querySelector('pre')?.dataset.runReadUnavailable).toBe('true');
      await act(async () => f.root.render(<Harness id="a" view={4} count={1} />));
      expect(held).toBeDefined();
      await act(async () => f.root.render(<Harness id="b" view={5} count={1} />));
      expect(JSON.parse(f.host.textContent!)).toEqual([['b', 'r-0']]);
      await act(async () => release(page(held!, 'a')));
      expect(JSON.parse(f.host.textContent!)).toEqual([['b', 'r-0']]);
      expect(
        requests.some(
          (request) => request.method === 'toolMessages.close' && request.readId === held!.readId,
        ),
      ).toBe(true);
      expect(
        requests.every(
          (request) =>
            request.method === 'toolMessages.runs' || request.method === 'toolMessages.close',
        ),
      ).toBe(true);
    } finally {
      await f.close();
    }
  });

  test('a single ask_user history row keeps its answer and shows the saved title when its original input is read', async () => {
    const f = fixture();
    const options = ['红色', '蓝色', '绿色'].map((label) => ({ label, description: label }));
    const answer = '红色, 蓝色, 绿色';
    const content = JSON.stringify({ answer, answers: { q1: options.map(({ label }) => label) } });
    const receipt = {
      ...message('answer', 'tool', '2', content),
      toolCallId: 'ask-call',
      sourceIds: ['original-execution'],
    };
    const execution: Execution = {
      id: 'original-execution',
      originStoreId: 'store',
      sessionId: receipt.sessionId,
      runId: receipt.runId,
      toolCallId: receipt.toolCallId,
      kind: 'tool',
      definitionId: 'ask_user',
      definitionVersion: '1',
      status: 'succeeded',
      resultRevision: '1',
      result: { outcome: 'succeeded', content },
      cancelRequestedAt: null,
    };
    function Activity({ source }: { source: Execution }) {
      const [expanded, setExpanded] = useState(false);
      const fact = nativeToolMessageFact({
        execution: source,
        message: receipt,
        messages: [receipt],
        sessionId: receipt.sessionId,
      })!;
      return (
        <ToolActivity
          messages={[desktopToolMessage(fact, receipt.id, receipt.content)]}
          traceSummaryTitle="询问了用户"
          onToggle={setExpanded}
          expanded={expanded}
          renderChildren={() => null}
        />
      );
    }
    const text = () =>
      Array.from(f.host.querySelectorAll('.tool-ask-text'), (node) => node.textContent);
    try {
      await act(async () => f.root.render(<Activity source={execution} />));
      const button = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
      await act(async () => button.click());
      expect(text()).toEqual([answer]);
      const question = '请选择你喜欢的颜色';
      await act(async () =>
        f.root.render(
          <Activity
            source={{
              ...execution,
              toolInput: { questions: [{ question, multiple: true, options }] },
            }}
          />,
        ),
      );
      expect(f.host.querySelector('button.tool-activity-summary')).toBe(button);
      expect(button.getAttribute('aria-expanded')).toBe('true');
      expect(button.textContent).toContain(question);
      expect(text()).toEqual([answer]);
      expect(f.host.querySelector('.tool-activity-content')?.textContent).not.toContain(question);
    } finally {
      await f.close();
    }
  });
}
