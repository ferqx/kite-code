import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { BrowserTasksContext } from '../../src/desktop/BrowserTaskCard';
import { Conversation } from '../../src/desktop/Conversation';
import { MessageContent } from '../../src/desktop/MessageContent';
import { ToolActivity } from '../../src/desktop/ToolActivity';
import { ToolGlyphIcon } from '../../src/desktop/ToolMessageIcon';
import { type ToolGlyph, toolGlyphs } from '../../src/desktop/tool-glyphs';
import { toolIconMotion } from '../../src/desktop/tool-icon-motion';
import type { Message } from '../../src/desktop/types';
import { desktopStyles } from '../desktop-styles.fixture';
import {
  agentOpening,
  render,
  terminal,
  thinking,
  traceHeadings,
  user,
  withConversationRoot,
} from './fixture';

export function registerRenderingTests() {
  test('each tool glyph has one finite animation track per moving part and keeps its drawing at rest', () => {
    for (const kind of Object.keys(toolGlyphs) as ToolGlyph[]) {
      const renderIcon = (moving: boolean) =>
        renderToStaticMarkup(<ToolGlyphIcon kind={kind} moving={moving} />);
      const active = renderIcon(true);
      expect(active.replace(' data-moving="true"', ''), kind).toBe(renderIcon(false));
      const { parts } = toolIconMotion(kind);
      expect(parts.length, kind).toBeGreaterThan(0);
      expect(parts.length, kind).toBe(active.match(/data-part=/gu)?.length ?? 0);
      for (const track of parts) {
        expect(JSON.stringify(track), kind).not.toMatch(/NaN|Infinity|undefined|null/u);
        expect(new Set(track.map((frame) => JSON.stringify(frame))).size, kind).toBeGreaterThan(1);
      }
    }
  });

  test('tool details keep the actual output without a routine status line', () => {
    for (const status of ['queued', 'running', 'completed'] as const) {
      const message: Message = {
        id: 'tool',
        role: 'tool',
        toolName: 'plugin_lookup',
        text: 'Visible output',
        status,
        settled: status === 'completed',
      };
      const dom = new JSDOM(
        renderToStaticMarkup(
          <ToolActivity
            messages={[message]}
            expanded
            onToggle={() => {}}
            renderChildren={() => null}
          />,
        ),
      );
      const detail = dom.window.document.querySelector('.tool-activity-content')!;
      expect(detail.textContent).toContain('Visible output');
      expect(detail.querySelector('.tool-detail-status')).toBeNull();
      dom.window.close();
    }
  });

  test.each([
    1200, 6400,
  ])('reasoning body of %ipx uses the same exit lifecycle without measuring height', async (height) => {
    await withConversationRoot(async (host, root) => {
      const messages: Message[] = [
        { ...user('input'), turnId: 'run' },
        { ...thinking('run'), settled: true, reasoningSource: 'source' },
        {
          id: 'answer',
          role: 'assistant',
          text: '原回复',
          turnId: 'run',
          settled: true,
          finalReply: true,
        },
        terminal('run', 'completed'),
      ];
      await act(async () =>
        root.render(
          <Conversation
            messages={messages}
            loading={false}
            selected
            connected
            traceTurns
            saveReading={() => {}}
            renderReasoning={() => <p>思考正文</p>}
          />,
        ),
      );
      await act(async () =>
        host.querySelector<HTMLButtonElement>('button.agent-turn-summary')!.click(),
      );
      const toggle = host.querySelector<HTMLButtonElement>('.conversation-reasoning > button')!;
      toggle.focus();
      await act(async () => toggle.click());
      const body = toggle.nextElementSibling!;
      Object.defineProperty(body, 'clientHeight', { value: height });
      const exit = Promise.withResolvers<void>();
      body.getAnimations = () => [
        {
          animationName: 'collapsible-motion-collapse',
          finished: exit.promise,
        } as unknown as Animation,
      ];
      await act(async () => toggle.click());
      expect(body.hasAttribute('inert')).toBe(true);
      expect(body.textContent).toBe('思考正文');
      await act(async () => exit.resolve());
      expect(body.hasAttribute('hidden')).toBe(true);
      expect(body.textContent).toBe('');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(host.ownerDocument.activeElement).toBe(toggle);
      await act(async () => toggle.click());
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(toggle.nextElementSibling?.textContent).toBe('思考正文');
      expect(toggle.nextElementSibling).toBe(body);
    });
  });

  test('a saved elapsed disclosure opens its verified process while other tool receipts are pending', async () => {
    await withConversationRoot(async (host, root) => {
      const rows: Message[] = [
        { ...user('prompt'), turnId: 'run' },
        { ...thinking('run'), settled: true, reasoningSource: 'saved-thinking' },
        {
          id: 'reply',
          role: 'assistant',
          text: '最后回复',
          turnId: 'run',
          settled: true,
          finalReply: true,
        },
        terminal('run', 'completed'),
      ];
      const draw = (pending: boolean) =>
        act(async () =>
          root.render(
            <Conversation
              messages={rows}
              loading={false}
              selected
              connected
              traceTurns
              pendingTraceToolTurns={pending ? new Set(['run']) : undefined}
              saveReading={() => {}}
              renderReasoning={() => <p>思考正文</p>}
            />,
          ),
        );
      await draw(true);
      const control = host.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
      await act(async () => control.click());
      expect(control.getAttribute('aria-expanded')).toBe('true');
      expect(host.querySelector('.conversation-reasoning button')?.textContent).toContain('已思考');
      expect(host.querySelector('.agent-turn-content')?.getAttribute('aria-busy')).toBe('true');
      await draw(false);
      expect(host.querySelector('button.agent-turn-summary')).toBe(control);
      expect(control.getAttribute('aria-expanded')).toBe('true');
      expect(host.querySelector('.agent-turn-content')?.hasAttribute('aria-busy')).toBe(false);
      expect(host.querySelectorAll('.agent-turn-final .message.assistant')).toHaveLength(1);
    });
  });

  test('a child report continues the latest user Turn once, before summary progress and reply', async () => {
    await withConversationRoot(async (host, root) => {
      const progress: Message = {
        id: 'progress',
        turnId: 'run',
        role: 'assistant',
        text: '两项工作已派发。',
        settled: true,
        finalReply: true,
      };
      const timing: Message = {
        id: 'summary-timing',
        turnId: 'summary',
        turnContinuationOf: 'run',
        conversationTurnId: 'run',
        agentReportContinuation: true,
        systemKind: 'turn_timing',
        role: 'system',
        text: '',
        settled: false,
        turnStartedAtMs: Date.now(),
      };
      const result = agentOpening.agentResult!;
      const opening: Message = {
        ...agentOpening,
        conversationTurnId: 'run',
        agentResult: {
          ...result,
          members: [
            {
              name: result.name,
              executionId: result.executionId,
              childSessionId: result.childSessionId,
              identity: result.childSessionId,
              outcome: result.outcome,
            },
            {
              name: '旧平板状态',
              executionId: 'tablet-dispatch',
              childSessionId: 'tablet-session',
              identity: 'tablet-session',
              outcome: 'cancelled',
            },
          ],
        },
      };
      const final: Message = {
        ...progress,
        id: 'reply',
        turnId: 'summary',
        text: '退款金额核对结果',
      };
      const thought: Message = {
        ...thinking('summary'),
        reasoningSource: 'summary-reasoning-source',
      };
      const opened: [string, string][] = [];
      const draw = (
        phase: 'waiting' | 'awaiting' | 'running' | 'terminal-before-reply' | 'completed',
        key = 'live',
      ) =>
        root.render(
          <Conversation
            key={key}
            traceTurns
            selected
            connected
            loading={false}
            messages={[
              { ...user('first'), turnId: 'run', conversationTurnId: 'run' },
              progress,
              ...(phase === 'running' || phase === 'completed'
                ? [opening, { ...thought, settled: phase === 'completed' }]
                : []),
              ...(phase === 'completed' ? [final] : []),
              ...(phase === 'terminal-before-reply' || phase === 'completed'
                ? [terminal('summary', 'completed')]
                : []),
              terminal('run', 'completed'),
              ...(phase === 'waiting' ? [] : [timing]),
            ]}
            turnActivity={
              phase !== 'awaiting' && phase !== 'running'
                ? undefined
                : {
                    turnId: 'summary',
                    status: 'running',
                    automaticAgentSummary: true,
                    awaitingAgentResultOpening: phase === 'awaiting' ? true : undefined,
                  }
            }
            initialReading={{ top: 0, follow: true, expanded: { 'turn:summary:complete': false } }}
            renderReasoning={() => <p>核对结论的依据</p>}
            onOpenAgentResultChild={(messageId, executionId) =>
              opened.push([messageId, executionId])
            }
            saveReading={() => {}}
          />,
        );
      await act(async () => draw('waiting'));
      const original = host.querySelector('[data-message-id="progress"]')!;
      expect(original.querySelector('.message-copy')).not.toBeNull();
      expect(original.closest('.agent-turn')?.getAttribute('data-turn-status')).toBe('completed');
      await act(async () => draw('awaiting'));
      expect(host.querySelector('[data-message-id="progress"]')).toBe(original);
      expect(original.querySelector('.message-meta')).toBeNull();
      expect(original.closest('[data-intermediate-reply]')).not.toBeNull();
      expect(host.querySelectorAll('.agent-turn')).toHaveLength(1);
      expect(host.querySelector('.conversation-viewport')?.getAttribute('aria-busy')).toBe('true');
      expect(host.textContent).not.toContain('正在汇总');
      await act(async () => draw('terminal-before-reply'));
      expect(original.querySelector('.message-meta')).toBeNull();
      expect(host.querySelectorAll('.conversation-trace-turn')).toHaveLength(1);

      await act(async () => draw('running'));
      expect(host.querySelector('[data-message-id="progress"]')).toBe(original);
      expect(original.querySelector('.message-meta')).toBeNull();
      expect(host.querySelectorAll('.agent-turn')).toHaveLength(1);
      expect(host.querySelectorAll('.user-message-body')).toHaveLength(1);
      const notice = host.querySelector('.agent-result-opening')!;
      const turn = notice.closest('.conversation-trace-turn')!;
      expect(turn.closest('.agent-turn')).toBe(original.closest('.agent-turn'));
      expect(turn.firstElementChild).toBe(notice.parentElement);
      expect(turn.querySelector(':scope > .agent-turn-summary-static')?.textContent).toContain(
        '正在汇总子 Agent 结果',
      );
      expect(turn.querySelector('.agent-turn-summary-row, .agent-turn-content')).toBeNull();
      const trace = turn.querySelector(':scope > .conversation-trace')!;
      const reasoning = trace.querySelector<HTMLButtonElement>('.conversation-reasoning button')!;
      expect(reasoning.getAttribute('aria-expanded')).toBe('false');
      await act(async () => reasoning.click());
      expect(trace.textContent).toContain('核对结论的依据');
      expect(notice.getAttribute('aria-label')).toBe(
        '退款金额核对、旧平板状态 · 2 项子 Agent 结果已到齐',
      );
      const trigger = notice.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(notice.querySelectorAll('.child-agent-creation-link')).toHaveLength(0);
      await act(async () => trigger.click());
      expect(notice.querySelectorAll('.tool-activity-content')).toHaveLength(1);
      expect(notice.querySelector('.conversation-trace-steps[data-grouped]')).toBeNull();
      const children = notice.querySelectorAll<HTMLButtonElement>('.child-agent-creation-link');
      expect([...children].map((row) => row.getAttribute('aria-description'))).toEqual([
        '已完成',
        '已取消',
      ]);
      await act(async () => children[1]!.click());
      expect(opened).toEqual([['accepted-result', 'tablet-dispatch']]);

      await act(async () => draw('completed'));
      expect(turn.querySelector('.agent-turn-summary, .agent-turn-content')).toBeNull();
      expect(turn.querySelector(':scope > .conversation-trace')).toBe(trace);
      expect(reasoning.getAttribute('aria-expanded')).toBe('true');
      expect(host.querySelector('.agent-result-opening')).toBe(notice);
      expect(host.querySelectorAll('.agent-result-opening')).toHaveLength(1);
      expect(turn.querySelector('[data-message-id="reply"]')).not.toBeNull();
      expect(turn.querySelector('[data-message-id="reply"] .message-copy')).not.toBeNull();
      expect(original.querySelector('.message-meta')).toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(host.querySelector('.conversation-turn-chain-link')).toBeNull();
      await act(async () => draw('completed', 'cold'));
      const cold = host.querySelector('.agent-result-opening')!;
      expect(cold.getAttribute('data-agent-result-source')).toBe('accepted-result');
      expect(cold.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded')).toBe(
        'false',
      );
      expect(
        cold.closest('.agent-turn')?.querySelector('[data-message-id="reply"]'),
      ).not.toBeNull();
      const coldSegment = cold.closest('.conversation-trace-turn')!;
      expect(coldSegment.querySelector('.agent-turn-summary, .agent-turn-content')).toBeNull();
      expect(
        coldSegment.querySelector(':scope > .conversation-trace .conversation-reasoning button'),
      ).not.toBeNull();
      expect(host.querySelector('[data-message-id="progress"] .message-meta')).toBeNull();
    });
  });

  test.each([
    ['stopped after the notice', 'cancelled', false, '你已停止'],
    ['stopped before the notice', 'cancelled', true, '你已停止'],
    ['failed with partial prose', 'failed', false, '本轮异常结束'],
    ['interrupted with partial prose', 'aborted', false, '本轮执行已中断'],
  ] as const)('a summary %s restores the latest delivered reply', async (_scenario, status, beforeOpening, label) => {
    await withConversationRoot(async (host, root) => {
      const createdAtMs = Date.UTC(2026, 11, 4, 6, 21);
      const progress: Message = {
        id: 'progress',
        turnId: 'run',
        role: 'assistant',
        text: '先核对原始凭证。',
        settled: true,
        finalReply: true,
        createdAtMs,
      };
      const opening = { ...agentOpening, conversationTurnId: 'run' };
      const delivered: Message = {
        ...progress,
        id: 'delivered',
        turnId: 'summary',
        text: '青岛的单据已齐。',
        copyText: '青岛的单据已齐。\n\n两个日期已经重新核对。',
      };
      const history = [
        { ...user('another-user-turn'), turnId: 'other', conversationTurnId: 'other' },
        { ...progress, id: 'other-reply', turnId: 'other' },
        terminal('other', 'completed'),
        { ...user('current-user-turn'), turnId: 'run', conversationTurnId: 'run' },
        progress,
        terminal('run', 'completed'),
        opening,
        delivered,
        terminal('summary', 'completed'),
      ];
      const timing: Message = {
        id: 'second-summary-timing',
        turnId: 'second-summary',
        turnContinuationOf: 'run',
        conversationTurnId: 'run',
        agentReportContinuation: true,
        systemKind: 'turn_timing',
        role: 'system',
        text: '',
        settled: false,
        turnStartedAtMs: createdAtMs + 1000,
      };
      const nextOpening: Message = {
        ...opening,
        id: 'second-result',
        turnId: timing.turnId,
        agentResult: { ...opening.agentResult!, sourceId: 'second-result' },
      };
      const prefix: Message = {
        id: 'unfinished',
        turnId: timing.turnId,
        role: 'assistant',
        text: '第二份报告还在整理。',
        settled: false,
      };
      const copied: string[] = [];
      const writeClipboardText = async (text: string) => {
        copied.push(text);
      };
      const historyEntryFacts = () => [];
      const draw = (messages: Message[], key = 'live') =>
        root.render(
          <Conversation
            key={key}
            traceTurns
            selected
            connected
            loading={false}
            messages={messages}
            historyEntryFacts={historyEntryFacts}
            writeClipboardText={writeClipboardText}
            saveReading={() => {}}
          />,
        );
      const reply = () => host.querySelector('[data-message-id="delivered"]')!;
      const previousBar = () => reply().querySelector('.message-meta');
      const prefixRows = status === 'cancelled' ? [] : [prefix];
      const timingOnly = { ...timing, settled: true };
      const stopped = terminal(timing.turnId!, status);
      const end = [
        timingOnly,
        nextOpening,
        ...prefixRows.map((message) => ({ ...message, settled: true })),
        stopped,
      ];

      await act(async () => draw(history));
      const original = reply();
      expect(previousBar()?.querySelector('time')?.dateTime).toBe(
        new Date(createdAtMs).toISOString(),
      );
      await act(async () => draw([...history, timing]));
      expect(reply()).toBe(original);
      expect(previousBar()).toBeNull();
      if (beforeOpening) {
        await act(async () => draw([...history, timingOnly, stopped]));
        expect(previousBar()).not.toBeNull();
      } else {
        await act(async () => draw([...history, timing, nextOpening, ...prefixRows]));
        expect(previousBar()).toBeNull();
      }

      const checkStopped = () => {
        expect(host.textContent).toContain(label);
        expect(host.querySelector('[data-message-id="progress"] .message-meta')).toBeNull();
        expect(host.querySelector('[data-message-id="other-reply"] .message-copy')).not.toBeNull();
        expect(previousBar()?.querySelector('time')?.dateTime).toBe(
          new Date(createdAtMs).toISOString(),
        );
        expect(host.querySelectorAll('.agent-result-opening')).toHaveLength(2);
        if (prefixRows.length) {
          const unfinished = host.querySelector('[data-message-id="unfinished"]');
          expect(unfinished?.textContent).toContain(prefix.text);
          expect(unfinished?.querySelector('.message-meta')).toBeNull();
        }
      };
      await act(async () => draw([...history, ...end]));
      expect(reply()).toBe(original);
      checkStopped();
      const copy = previousBar()!.querySelector<HTMLButtonElement>('.message-copy')!;
      await act(async () => copy.click());
      expect(copied).toEqual([delivered.copyText!]);
      await act(async () => draw([...history, ...end], 'cold'));
      checkStopped();

      await act(async () =>
        draw(
          [
            ...history,
            ...end,
            {
              ...timing,
              id: 'third-summary-timing',
              turnId: 'third-summary',
              turnStartedAtMs: createdAtMs + 2000,
            },
          ],
          'cold',
        ),
      );
      expect(previousBar()).toBeNull();
      expect(host.querySelector('[data-message-id="other-reply"] .message-copy')).not.toBeNull();
    });
  });

  test('summary ownership never follows the newest user by adjacency, before or after Run metadata arrives', async () => {
    await withConversationRoot(async (host, root) => {
      const reply = (id: string, turnId: string): Message => ({
        id,
        turnId,
        role: 'assistant',
        text: id,
        settled: true,
        finalReply: true,
      });
      const independentOpening: Message = {
        ...agentOpening,
        id: 'independent-source',
        turnId: 'independent-summary',
        turnContinuationOf: 'latest-work',
        agentResult: {
          ...agentOpening.agentResult!,
          sourceId: 'independent-source',
          name: '手续费核对',
        },
      };
      const original = [
        { ...user('first-question'), turnId: 'run', conversationTurnId: 'run' },
        reply('原任务进展', 'run'),
        terminal('run', 'completed'),
      ];
      const latest = [
        { ...user('latest-question'), turnId: 'latest-work', conversationTurnId: 'latest-work' },
        reply('新任务进展', 'latest-work'),
        terminal('latest-work', 'completed'),
      ];
      const reports = [
        agentOpening,
        reply('原任务汇总', 'summary'),
        terminal('summary', 'completed'),
        independentOpening,
        reply('独立任务汇总', 'independent-summary'),
        terminal('independent-summary', 'completed'),
      ];
      const draw = (messages: Message[], key = 'live') =>
        root.render(
          <Conversation
            key={key}
            traceTurns
            selected
            connected
            loading={false}
            messages={messages}
            preserveReadingAnchor
            saveReading={() => {}}
          />,
        );

      await act(async () => draw([...original, ...latest]));
      const originalReply = host.querySelector('[data-message-id="原任务进展"]')!;
      const latestReply = host.querySelector('[data-message-id="新任务进展"]')!;
      await act(async () => draw([...original, ...latest, ...reports]));
      const check = () => {
        const turns = host.querySelectorAll('.agent-turn');
        expect(turns).toHaveLength(2);
        expect(turns[0]!.querySelectorAll('.agent-result-opening')).toHaveLength(0);
        expect(turns[1]!.querySelectorAll('.agent-result-opening')).toHaveLength(0);
        expect(
          [...host.querySelectorAll('[data-final-reply="true"]')].map((node) =>
            node.getAttribute('data-message-id'),
          ),
        ).toEqual(['原任务进展', '新任务进展', '原任务汇总', '独立任务汇总']);
        expect(
          [...host.querySelectorAll('.agent-result-opening')].map((node) =>
            node.getAttribute('data-agent-result-source'),
          ),
        ).toEqual(['accepted-result', 'independent-source']);
        expect(host.querySelectorAll('.conversation-trace-turn')).toHaveLength(4);
        expect(host.querySelector('.conversation-turn-chain-link')).toBeNull();
      };
      check();
      expect(host.querySelector('[data-message-id="原任务进展"]')).toBe(originalReply);
      expect(host.querySelector('[data-message-id="新任务进展"]')).toBe(latestReply);
      expect(latestReply.querySelector('.message-copy')).not.toBeNull();
      const verified = reports.map((message) =>
        message.agentResultOpening
          ? { ...message, conversationTurnId: message.turnId === 'summary' ? 'run' : 'latest-work' }
          : message,
      );
      await act(async () => draw([...original, ...latest, ...verified]));
      check();
      expect(host.querySelector('[data-message-id="原任务进展"]')).toBe(originalReply);
      expect(host.querySelector('[data-message-id="新任务进展"]')).toBe(latestReply);
      expect(latestReply.querySelector('.message-copy')).toBeNull();
      await act(async () => draw([...original, ...latest, ...verified], 'cold'));
      check();
    });
  });

  test('a single accepted agent report still has an expandable opening and exact child link', async () => {
    await withConversationRoot(async (host, root) => {
      const opened: [string, string][] = [];
      await act(async () =>
        root.render(
          <Conversation
            traceTurns
            selected
            connected
            loading={false}
            messages={[agentOpening]}
            onOpenAgentResultChild={(messageId, executionId) =>
              opened.push([messageId, executionId])
            }
            saveReading={() => {}}
          />,
        ),
      );
      const notice = host.querySelector('.agent-result-opening')!;
      expect(notice.getAttribute('aria-label')).toBe('退款金额核对 · 子 Agent 报告已到');
      expect(notice.closest('.agent-turn')).toBeNull();
      const trigger = notice.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      await act(async () => trigger.click());
      const child = notice.querySelector<HTMLButtonElement>('.child-agent-creation-link')!;
      expect(child.getAttribute('aria-description')).toBe('已完成');
      await act(async () => child.click());
      expect(opened).toEqual([['accepted-result', 'amount-dispatch']]);
    });
  });

  test('reasoning-only terminal turns retain their facts and elapsed summary between the original user messages', () => {
    for (const status of ['completed', 'cancelled', 'aborted'] as const) {
      const { document, html } = render([
        user('first'),
        thinking('run'),
        terminal('run', status),
        user('second'),
      ]);
      const turn = document.querySelector('.agent-turn');
      expect(turn?.getAttribute('data-turn-status')).toBe(status);
      expect(turn?.textContent).toBe('用时未知');
      expect(turn?.querySelector('button')).toBeNull();
      expect(turn?.querySelector('.agent-turn-process-messages')).toBeNull();
      expect(document.querySelector('[aria-label="会话消息"]')?.getAttribute('aria-busy')).toBe(
        'false',
      );
      expect(html.indexOf('first')).toBeLessThan(html.indexOf('agent-turn'));
      expect(html.indexOf('agent-turn')).toBeLessThan(html.indexOf('second'));
      expect(html).not.toContain('PRIVATE REASONING');
      expect(html).not.toContain('正在思考');
    }
  });

  test('active reasoning is an activity marker and never calls the host body renderer', () => {
    const { calls, html, document } = render([user('first'), thinking('run')], true, true);
    expect(html).toContain('正在思考');
    expect(calls).toEqual(['first']);
    expect(html).not.toContain('PRIVATE REASONING');
    expect(html).not.toContain('thinking 消息');
    expect(document.querySelector('.agent-turn button')).toBeNull();
    expect(document.querySelector('.agent-turn [role="status"]')?.textContent).toContain(
      '正在思考',
    );
    expect(document.querySelector('[aria-label="会话消息"]')?.getAttribute('aria-busy')).toBe(
      'true',
    );
    const inferred = render([user('first'), thinking('run')]);
    expect(inferred.document.querySelector('.agent-turn [role="status"]')?.textContent).toContain(
      '正在思考',
    );
    expect(inferred.document.querySelector('.agent-turn button')).toBeNull();
  });

  test('a created child keeps one standalone tool row in the original position among Trace steps', () => {
    const tool = (id: string, toolName: string): Message => ({
      id,
      turnId: 'run',
      role: 'tool',
      toolName,
      text: '',
      settled: true,
      status: 'completed',
    });
    const html = renderToStaticMarkup(
      <Conversation
        traceTurns
        messages={[
          {
            ...tool('shell', 'shell_execute'),
            shell: { operation: 'execute', jobStatus: 'succeeded' },
          },
          tool('child', 'spawn_agent'),
          tool('read', 'read_file'),
        ]}
        selected
        connected
        loading={false}
        turnActivity={{ turnId: 'run', status: 'running' }}
        saveReading={() => {}}
        renderToolActivity={([message]) => <span data-tool={message?.id}>{message?.toolName}</span>}
      />,
    );
    const document = new JSDOM(html).window.document;
    expect(document.querySelectorAll('[data-tool="child"]')).toHaveLength(1);
    expect(
      document.querySelector('[data-tool="child"]')?.closest('.conversation-trace'),
    ).toBeNull();
    expect(
      [...document.querySelectorAll('[data-tool]')].map((node) => node.getAttribute('data-tool')),
    ).toEqual(['shell', 'child', 'read']);
    expect(document.querySelectorAll('.conversation-trace-trigger')).toHaveLength(0);
  });

  test('a single file tool exposes its original target and approval on its first visible row', async () => {
    const file: Message = {
      id: 'live-file',
      presentationKey: 'original-file',
      turnId: 'run',
      role: 'tool',
      toolName: 'read_file',
      target: 'docs/notes.md',
      text: '',
      status: 'completed',
      settled: true,
      approval: { source: 'auto', state: 'approved' },
    };
    await withConversationRoot(async (host, root) => {
      const opened: string[] = [];
      await act(async () =>
        root.render(
          <Conversation
            traceTurns
            messages={[file, { ...thinking('run'), text: '', tracePending: 'reasoning' }]}
            loading={false}
            selected
            connected
            saveReading={() => {}}
            openFile={(path) => opened.push(path)}
            turnActivity={{ turnId: 'run', status: 'running' }}
          />,
        ),
      );
      const trace = host.querySelector('.conversation-trace')!;
      expect(trace.querySelectorAll(':scope > .conversation-trace-trigger')).toHaveLength(0);
      expect(trace.querySelectorAll('[data-trace-line]')).toHaveLength(1);
      const link = trace.querySelector<HTMLButtonElement>('button.file-link')!;
      expect(link.textContent).toBe(file.target!);
      expect(trace.querySelector('.tool-approval-approved')?.getAttribute('aria-label')).toBe(
        '已自动批准',
      );
      expect(trace.querySelector('button[aria-expanded]')).toBeNull();
      await act(async () => link.click());
      expect(opened).toEqual(['docs/notes.md']);
    });
  });

  test('a single Agent wait in the current trace opens directly to its result', () => {
    const wait: Message = {
      id: 'wait',
      turnId: 'run',
      role: 'tool',
      toolName: 'wait_agent_events',
      title: '等待 Agent 事件',
      text: '等待期间暂无新事件',
      agentWait: true,
      status: 'completed',
      settled: true,
    };
    const renderWait = (message: Message, open: boolean) =>
      new JSDOM(
        renderToStaticMarkup(
          <Conversation
            traceTurns
            messages={[message]}
            selected
            connected
            loading={false}
            initialReading={{
              top: 0,
              follow: true,
              expanded: { 'turn:run:complete': true, 'activity:wait': open },
            }}
            turnActivity={{ turnId: 'run', status: 'running' }}
            saveReading={() => {}}
          />,
        ),
      ).window.document;

    for (const open of [false, true]) {
      const document = renderWait(wait, open);
      const headings = document.querySelectorAll('.conversation-trace [data-trace-line]');
      expect(headings).toHaveLength(1);
      expect(headings[0]?.textContent).toBe(wait.title!);
      expect(headings[0]?.getAttribute('aria-expanded')).toBe(String(open));
      expect(document.querySelector('.conversation-trace-steps')).toBeNull();
      expect(document.querySelector('.tool-detail')?.textContent).toBe(
        open ? wait.text : undefined,
      );
    }

    const pending = renderWait({ ...wait, text: '', status: 'running', settled: false }, false);
    expect(pending.querySelector('.conversation-trace [aria-expanded]')).toBeNull();
    expect(pending.querySelector('.conversation-trace [data-status="running"]')?.textContent).toBe(
      wait.title!,
    );
    const failed: Message = {
      ...wait,
      text: '事件游标无效，子 Agent 可继续运行。',
      status: 'failed',
    };
    for (const open of [false, true]) {
      const document = renderWait(failed, open);
      expect(document.querySelector('.conversation-trace [data-status="error"]')?.textContent).toBe(
        wait.title!,
      );
      expect(document.querySelector('.tool-detail-status')?.textContent).toBe(
        open ? failed.text : undefined,
      );
      expect(document.querySelector('.tool-detail-scroll')).toBeNull();
    }
  });

  test('an open standalone tool keeps its detail when a new step joins the trace', async () => {
    await withConversationRoot(async (host, root) => {
      const later: Message = {
        id: 'later',
        turnId: 'run',
        role: 'tool',
        toolName: 'read_file',
        target: 'later.md',
        status: 'running',
        settled: false,
        text: '',
      };
      for (const toolName of ['wait_agent_events', 'shell_execute'] as const) {
        const output = 'stable original result';
        const earlier: Message = {
          ...later,
          id: toolName,
          toolName,
          title: toolName === 'shell_execute' ? '运行命令' : '等待 Agent 事件',
          target: undefined,
          status: 'completed',
          settled: true,
          text: output,
          agentWait: toolName === 'wait_agent_events' || undefined,
          shell:
            toolName === 'shell_execute'
              ? { operation: 'execute', jobStatus: 'succeeded', command: 'printf example', output }
              : undefined,
        };
        const draw = (messages: Message[]) =>
          act(async () => {
            root.render(
              <Conversation
                key={toolName}
                traceTurns
                messages={messages}
                selected
                connected
                loading={false}
                saveReading={() => {}}
                turnActivity={{ turnId: 'run', status: 'running' }}
              />,
            );
          });
        await draw([earlier]);
        const trace = host.querySelector('.conversation-trace')!;
        expect(trace.querySelector(':scope > .conversation-trace-trigger')).toBeNull();
        const tool = trace.querySelector('.tool-activity')!;
        const toggle = tool.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
        await act(async () => toggle.click());
        const detail = tool.querySelector('.tool-activity-content')!;
        expect(detail.textContent).toContain(output);
        await draw([earlier, later]);
        expect(host.querySelector('.conversation-trace') === trace).toBe(true);
        const groupToggle = trace.querySelector<HTMLButtonElement>(
          ':scope > .conversation-trace-trigger',
        )!;
        expect(groupToggle.getAttribute('aria-expanded')).toBe('true');
        expect(trace.querySelectorAll('.conversation-trace-steps > .tool-activity')).toHaveLength(
          2,
        );
        const firstTool = trace.querySelector('.conversation-trace-steps > .tool-activity')!;
        const firstToggle = firstTool.querySelector('button[aria-expanded]')!;
        const firstDetail = firstTool.querySelector('.tool-activity-content')!;
        expect(firstTool === tool).toBe(true);
        expect(firstToggle === toggle).toBe(true);
        expect(firstDetail === detail).toBe(true);
        expect(firstToggle.getAttribute('aria-expanded')).toBe('true');
        expect(firstDetail.textContent).toContain(output);
        await draw([earlier, { ...later, status: 'completed', settled: true }]);
        expect(
          trace.querySelector('.conversation-trace-steps > .tool-activity') === firstTool,
        ).toBe(true);
        expect(firstTool.querySelector('button[aria-expanded]') === firstToggle).toBe(true);
        expect(firstTool.querySelector('.tool-activity-content') === firstDetail).toBe(true);
        expect(groupToggle.getAttribute('aria-expanded')).toBe('true');
        await act(async () => groupToggle.click());
        expect(groupToggle.getAttribute('aria-expanded')).toBe('false');
        await act(async () => groupToggle.click());
        expect(trace.querySelector('.tool-activity-content')?.textContent).toContain(output);
      }
    });
  });

  test('a trace mirrors the newest running tool and keeps failures local to the failed row', () => {
    const thought = { ...thinking('run'), reasoningSource: 'original-thought' };
    const read: Message = {
      id: 'read',
      turnId: 'run',
      role: 'tool',
      text: '',
      toolName: 'read_file',
      status: 'running',
      settled: false,
      toolStartOrder: 1,
    };
    const shell: Message = {
      ...read,
      id: 'shell',
      toolName: 'shell_execute',
      toolStartOrder: 2,
    };
    const complete = (message: Message): Message => ({
      ...message,
      settled: true,
      status: 'completed',
    });
    const renderTrace = (messages: Message[], open = false) =>
      new JSDOM(
        renderToStaticMarkup(
          <Conversation
            traceTurns
            messages={messages}
            loading={false}
            selected
            connected
            initialReading={{
              top: 0,
              follow: true,
              expanded: {
                'turn:run:complete': true,
                'trace-turn:turn:run': open,
                [thought.id]: open,
                'activity:shell': open,
              },
            }}
            turnActivity={{
              turnId: 'run',
              status: messages.some((message) => !message.settled) ? 'running' : 'completed',
            }}
            renderReasoning={() => <p>已保存的思考摘要</p>}
            saveReading={() => {}}
          />,
        ),
      ).window.document;
    const summary = '.conversation-trace > button > .conversation-trace-line';
    const paths = (node: ParentNode) =>
      [...node.querySelectorAll('path')].map((path) => path.getAttribute('d'));
    const expectIcon = (line: Element, name: string, moving = false) => {
      const marker = line.firstElementChild!;
      expect(line.hasAttribute('data-trace-line')).toBe(true);
      expect(marker.getAttribute('data-slot')).toBe('trace-icon');
      expect(marker.getAttribute('aria-hidden')).toBe('true');
      expect(marker.querySelector('.conversation-trace-progress')).toBeNull();
      const svg = marker.querySelector('svg')!;
      expect(svg.getAttribute('data-tool-glyph')).toBe(name);
      expect(svg.hasAttribute('data-moving')).toBe(moving);
      return svg;
    };

    const expectProgress = (line: Element) => {
      const marker = line.firstElementChild!;
      expect(marker.getAttribute('data-slot')).toBe('trace-icon');
      expect(marker.getAttribute('aria-hidden')).toBe('true');
      const sparkles = marker.querySelector('svg.conversation-trace-progress')!;
      expect(sparkles.getAttribute('fill')).toBe('currentColor');
      expect(sparkles.querySelector('path.conversation-trace-star')).not.toBeNull();
      expect(sparkles.querySelector('path.conversation-trace-spark')).not.toBeNull();
      expect(sparkles.querySelector('path.conversation-trace-dot')).not.toBeNull();
    };
    const activeThought = traceHeadings(renderTrace([thought]))[0]!;
    expectProgress(activeThought);
    const completedThought = traceHeadings(renderTrace([complete(thought)]))[0]!;
    expect(completedThought.textContent).toBe('已思考');
    expect(completedThought.querySelector('.conversation-trace-progress')).toBeNull();
    expect(completedThought.querySelector('.trace-thought')?.getAttribute('fill')).toBe(
      'currentColor',
    );
    expect(completedThought.querySelector('.conversation-trace-star')?.outerHTML).toBe(
      activeThought.querySelector('.conversation-trace-star')?.outerHTML,
    );
    expect(paths(completedThought)).toEqual(paths(activeThought));
    expectIcon(traceHeadings(renderTrace([complete(read)]))[0]!, 'read');
    const running = renderTrace([complete(thought), read, shell]).querySelector(summary)!;
    expect(running.textContent).toBe('运行命令');
    expect(running.getAttribute('data-status')).toBe('running');
    expectIcon(running, 'shell', true);
    const concurrent = renderTrace([complete(thought), read, shell], true);
    const outer = expectIcon(concurrent.querySelector(summary)!, 'shell', true);
    const inner = expectIcon(
      concurrent.querySelector('.shell-activity .tool-activity-summary')!,
      'shell',
      true,
    );
    expect(paths(outer)).toEqual(paths(inner));
    expectIcon(concurrent.querySelector('.tool-activity-step')!, 'read', true);
    expectIcon(
      renderTrace([complete(thought), read, complete(shell)]).querySelector(summary)!,
      'read',
      true,
    );

    const failed = { ...complete(read), status: 'failed' as const, text: 'read failed' };
    for (const last of [shell, complete(shell)]) {
      const mixed = renderTrace([complete(thought), failed, last], true);
      const title = mixed.querySelector(summary)!;
      expect(title.getAttribute('data-status')).not.toBe('error');
      expect(title.closest('.conversation-trace')!.hasAttribute('data-chain-active')).toBe(
        !last.settled,
      );
      expect(
        mixed.querySelector('.tool-activity-summary[data-status="error"]')?.textContent,
      ).toContain('读取');
      expect(mixed.querySelectorAll('[data-status="error"]')).toHaveLength(1);
    }

    const grouped = renderTrace([complete(thought), complete(read), complete(shell)], true);
    expectIcon(grouped.querySelector(summary)!, 'read');
    const reasoningLine = grouped.querySelector(
      '.conversation-reasoning .conversation-trace-line',
    )!;
    expect(paths(reasoningLine)).toEqual(paths(completedThought));
    expect(reasoningLine.querySelector('.conversation-trace-progress')).toBeNull();
    expect(reasoningLine.textContent).toBe('已思考');
    expectIcon(grouped.querySelector('.conversation-trace-steps .tool-activity-step')!, 'read');
    expectIcon(
      grouped.querySelector('.conversation-trace-steps .shell-activity .tool-activity-summary')!,
      'shell',
    );
    const css = desktopStyles();
    const guideSelector = css.match(/([^{}]+)\{\s*--trace-guide-width:/)?.[1];
    expect(guideSelector).toBeDefined();
    const guides = (document: Document) => {
      document.body.classList.add('kite-client');
      return document.querySelectorAll(guideSelector!.replaceAll('::before', ''));
    };
    expect(guides(renderTrace([complete(thought)]))).toHaveLength(0);
    expect(guides(renderTrace([complete(thought)], true))).toHaveLength(1);
    expect(guides(renderTrace([complete(shell)], true))).toHaveLength(1);
    expect(guides(grouped)).toHaveLength(3);
  });

  test('host-confirmed hidden non-tool records never create a row or invoke the body renderer', () => {
    const { calls, document } = render(
      [
        user('first'),
        {
          id: 'tool-model',
          role: 'assistant',
          turnId: 'run',
          text: '',
          settled: false,
          presentation: 'hidden',
        },
        {
          id: 'tool:failure',
          role: 'tool',
          turnId: 'run',
          text: 'Real failure',
          settled: true,
          presentation: 'hidden',
          status: 'failed',
        },
      ],
      true,
      true,
    );
    expect(calls).toEqual(['first', 'tool:failure']);
    expect(document.querySelector('.message.assistant')).toBeNull();
    expect(document.body.textContent).toContain('Real failure');
    expect(document.querySelector('.agent-turn-status-label')?.textContent).toBe('进行中');
    expect(document.querySelector('.response-status')).toBeNull();
  });

  test('timing-only completed turns keep exact identities and never render private markers through the host', () => {
    const timing: Message = {
      id: 'timing:first',
      turnId: 'first-run',
      role: 'system',
      systemKind: 'turn_timing',
      text: 'PRIVATE TIMING',
      settled: true,
      turnStartedAtMs: 1000,
      turnFinishedAtMs: 4000,
    };
    const result = render(
      [
        user('first-user'),
        timing,
        terminal('first-run', 'completed'),
        user('second-user'),
        thinking('second-run'),
        terminal('second-run', 'cancelled'),
      ],
      true,
    );
    expect(result.calls).toEqual(['first-user', 'second-user']);
    expect(
      [...result.document.querySelectorAll('.agent-turn')].map((turn) =>
        turn.getAttribute('data-turn-status'),
      ),
    ).toEqual(['completed', 'cancelled']);
    expect(result.document.querySelector('.agent-turn')?.textContent).toContain('3 秒');
    expect(result.document.querySelector('.agent-turn button')).toBeNull();
    expect(result.html.indexOf('first-user')).toBeLessThan(result.html.indexOf('agent-turn'));
    expect(result.html.indexOf('agent-turn')).toBeLessThan(result.html.indexOf('second-user'));
    expect(result.html).not.toContain('PRIVATE');
  });

  for (const markerFirst of [true, false]) {
    test(`a structural timing marker keeps immediately running status below its original input (marker first: ${markerFirst})`, () => {
      const first: Message = { ...user('original'), turnId: 'run' };
      const timing: Message = {
        id: 'timing',
        turnId: 'run',
        role: 'system',
        systemKind: 'turn_timing',
        text: '',
        settled: false,
      };
      const later: Message = { ...user('later'), turnId: 'later-turn' };
      const rows = markerFirst ? [timing, first] : [first, timing];
      const { document } = render(
        [...rows, later, terminal('later-turn', 'completed')],
        false,
        true,
      );
      const entries = [...document.querySelectorAll('.message.user,.agent-turn')].map((el) =>
        el.classList.contains('agent-turn')
          ? el.getAttribute('data-turn-status')
          : el.getAttribute('data-message-id'),
      );
      expect(entries).toEqual(['original', 'running', 'later', 'completed']);
      expect(document.querySelector('.agent-turn-status-label')?.textContent).toBe('进行中');
    });
  }

  test('Native immediately shows one running status below an unacknowledged original, then retains order on durable handoff', () => {
    const timing: Message = {
      id: 'native-run-timing',
      turnId: 'run',
      presentationKey: 'new-command',
      role: 'system',
      systemKind: 'turn_timing',
      text: '',
      settled: false,
    };
    const pending: Message = { ...user('new-command'), text: 'same input', delivery: 'unknown' };
    const saved: Message = {
      ...user('saved-message'),
      turnId: 'run',
      presentationKey: 'new-command',
      text: 'same input',
    };
    const prior: Message = { ...user('other-command'), text: 'same input', turnId: 'prior' };
    for (const input of [pending, saved])
      for (const pair of [
        [timing, input],
        [input, timing],
      ]) {
        const html = renderToStaticMarkup(
          <Conversation
            traceTurns
            messages={[prior, terminal('prior', 'completed'), ...pair]}
            loading={false}
            selected
            connected
            saveReading={() => {}}
            turnActivity={{ turnId: 'run', status: 'running' }}
          />,
        );
        const doc = new JSDOM(html).window.document;
        const entries = [...doc.querySelectorAll('.message.user,.agent-turn')].map(
          (el) => el.getAttribute('data-message-id') ?? el.getAttribute('data-turn-status'),
        );
        expect(entries).toEqual(['other-command', 'completed', input.id, 'running']);
        expect(doc.querySelector('.agent-turn[data-turn-status=running]')?.textContent).toContain(
          '进行中',
        );
      }
  });

  test('a stopped trace needs output from its own turn to keep an elapsed heading', async () => {
    await withConversationRoot(async (host, root) => {
      const input = { ...user('new'), turnId: 'run' };
      const prior: Message = {
        id: 'prior-reply',
        turnId: 'prior',
        role: 'assistant',
        text: '上一轮回复',
        settled: true,
        finalReply: true,
      };
      const timing: Message = {
        id: 'timing',
        turnId: 'run',
        role: 'system',
        systemKind: 'turn_timing',
        text: '',
        settled: true,
        turnStartedAtMs: 1000,
        turnFinishedAtMs: 2110,
      };
      const draw = (rows: Message[]) =>
        act(async () =>
          root.render(
            <Conversation
              traceTurns
              messages={[
                prior,
                terminal('prior', 'completed'),
                input,
                ...rows,
                timing,
                terminal('run', 'cancelled'),
              ]}
              turnActivity={{ turnId: 'run', status: 'running' }}
              loading={false}
              selected
              connected
              saveReading={() => {}}
            />,
          ),
        );
      const current = () => host.querySelector('.agent-turn[data-turn-status="cancelled"]')!;
      await draw([
        { ...thinking('run'), text: '', tracePending: 'reasoning' },
        { ...user('guide'), turnId: 'run', inputKind: 'input.steer' },
      ]);
      expect(current().textContent).toContain('你已停止');
      expect(current().querySelectorAll('.agent-turn-summary')).toHaveLength(0);
      expect(host.querySelectorAll('.agent-turn-summary')).toHaveLength(1);
      for (const output of [
        { ...thinking('run'), text: '', reasoningSource: 'saved', settled: true },
        {
          id: 'tool:read',
          turnId: 'run',
          role: 'tool',
          toolName: 'read_file',
          text: 'a.ts',
          settled: true,
        },
      ] satisfies Message[]) {
        await draw([output]);
        expect(current().querySelector('.agent-turn-summary')?.textContent).toBe('用时 2 秒');
        expect(current().textContent).toContain('你已停止');
        expect(current().textContent).not.toContain('进行中');
      }
    });
  });

  test('late Native terminal markers anchor a no-output turn after its exact original user', () => {
    const firstUser: Message = { ...user('first-user'), turnId: 'first-run' };
    const secondUser: Message = { ...user('second-user'), turnId: 'second-run' };
    const reply: Message = {
      id: 'reply',
      turnId: 'second-run',
      role: 'assistant',
      text: 'Second reply',
      settled: true,
      finalReply: true,
    };
    const timing: Message = {
      id: 'timing:first',
      turnId: 'first-run',
      role: 'system',
      systemKind: 'turn_timing',
      text: '',
      settled: true,
      turnStartedAtMs: 1000,
      turnFinishedAtMs: 2000,
    };
    const { document } = render([
      firstUser,
      secondUser,
      reply,
      timing,
      terminal('first-run', 'cancelled'),
      terminal('second-run', 'completed'),
    ]);
    const ordered = [...document.querySelectorAll('.message.user, .agent-turn')];
    expect(
      ordered.map((element) =>
        element.classList.contains('agent-turn')
          ? element.getAttribute('data-turn-status')
          : element.querySelector('.user-message-body')?.textContent?.trim(),
      ),
    ).toEqual(['first-user', 'cancelled', 'second-user', 'completed']);
    expect(
      [...document.querySelectorAll('.message.user .message-time')].map((time) => time.textContent),
    ).toEqual(['时间未知', '时间未知']);
    expect(document.querySelector('.agent-turn .message.user')).toBeNull();
    expect(document.querySelector('.agent-turn')?.querySelector('button') === null).toBe(true);
    expect(render([firstUser]).document.querySelector('.agent-turn') === null).toBe(true);
  });

  test('hidden reasoning does not split adjacent exploration calls and failure receipts stay in their Turn process', () => {
    const tool = (id: string): Message => ({
      id,
      turnId: 'run',
      role: 'tool',
      text: '',
      settled: false,
      presentation: 'exploration',
      presentationGroupId: id,
      toolName: 'files.read',
      status: 'running',
    });
    const grouped: number[] = [];
    const html = renderToStaticMarkup(
      <Conversation
        messages={[user('first'), tool('tool:a'), thinking('run'), tool('tool:b')]}
        selected
        connected
        loading={false}
        saveReading={() => {}}
        renderToolActivity={(messages) => {
          grouped.push(messages.length);
          return <span>tools</span>;
        }}
      />,
    );
    expect(grouped).toEqual([2]);
    const document = new JSDOM(html).window.document;
    expect(document.querySelector('.agent-turn button')).toBeNull();
    expect(document.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe('open');
    expect(html).not.toContain('PRIVATE REASONING');
    const failure: Message = {
      id: 'failure:run',
      turnId: 'run',
      role: 'system',
      systemKind: 'turn_failure',
      text: 'Actual failure',
      status: 'failed',
      settled: true,
    };
    const failed = render([user('first'), thinking('run'), failure]);
    expect(failed.document.querySelector('.agent-turn')?.getAttribute('data-turn-status')).toBe(
      'failed',
    );
    expect(failed.document.querySelector('.agent-turn-summary')?.textContent).toBe('用时未知');
    expect(failed.document.querySelector('.agent-turn-failure')).toBeNull();
    expect(failed.document.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe(
      'open',
    );
    expect(failed.document.querySelector('.turn-failure')?.textContent).toContain('Actual failure');
    expect(failed.document.querySelector('.turn-failure')?.getAttribute('role')).toBe('alert');
    expect(failed.document.querySelector('.turn-failure')?.classList.contains('message')).toBe(
      false,
    );
    const expanded = new JSDOM(
      renderToStaticMarkup(
        <Conversation
          messages={[user('first'), thinking('run'), failure]}
          loading={false}
          selected
          connected
          initialReading={{ top: 0, follow: false, expanded: { 'turn:run:complete': true } }}
          saveReading={() => {}}
        />,
      ),
    );
    try {
      expect(
        expanded.window.document.querySelector('.agent-turn-process-messages .turn-failure')
          ?.textContent,
      ).toContain('Actual failure');
    } finally {
      expanded.window.close();
    }
  });

  test('cold and restored active processes start fully expanded without replaying an opening animation', () => {
    const messages: Message[] = [
      {
        id: 'reply',
        role: 'assistant',
        turnId: 'run',
        text: 'Working',
        settled: false,
      },
    ];
    for (const restored of [false, true]) {
      const html = renderToStaticMarkup(
        <Conversation
          messages={messages}
          loading={false}
          selected
          connected
          turnActivity={{ turnId: 'run', status: 'running' }}
          initialReading={
            restored
              ? { top: 42, follow: false, expanded: { 'turn:run:process': false } }
              : undefined
          }
          saveReading={() => {}}
        />,
      );
      const dom = new JSDOM(html);
      try {
        expect(
          dom.window.document.querySelector('.agent-turn-process')?.getAttribute('data-state'),
        ).toBe('open');
        expect(dom.window.document.querySelector('button.agent-turn-summary')).toBeNull();
        expect(dom.window.document.querySelector('.agent-turn-chevron')).toBeNull();
        expect(
          dom.window.document
            .querySelector('.agent-turn-process')
            ?.getAttribute('data-restored-expanded'),
        ).toBe('true');
        expect(
          dom.window.document.querySelector('.agent-turn-process-messages')?.textContent,
        ).toContain('Working');
      } finally {
        dom.window.close();
      }
    }
  });

  test('only exact Turn guidance joins the process; first input and failed or unknown deliveries retain their original boundary', () => {
    const guidance: Message = {
      id: 'steer',
      turnId: 'run',
      inputKind: 'input.steer',
      role: 'user',
      text: '真实引导',
      settled: true,
    };
    for (const delivery of [undefined, 'sending', 'failed', 'unknown'] as const) {
      const first: Message = { ...user('first'), turnId: 'run' };
      const candidate = { ...guidance, delivery, settled: delivery === undefined };
      const { document } = render(
        [
          first,
          { id: 'before', turnId: 'run', role: 'assistant', text: 'before', settled: true },
          candidate,
          { id: 'after', turnId: 'run', role: 'assistant', text: 'after', settled: false },
        ],
        false,
        true,
      );
      expect(
        document.querySelector('[data-message-id="first"]')!.closest('.agent-turn'),
      ).toBeNull();
      const steer = document.querySelector('[data-message-id="steer"]')!;
      if (delivery === 'failed' || delivery === 'unknown') {
        expect(steer.closest('.agent-turn')).toBeNull();
        expect(steer.querySelector('[role="alert"]')!.textContent).toContain(
          delivery === 'failed' ? '发送失败' : '发送结果待确认',
        );
        expect(steer.textContent).toContain('真实引导');
      } else {
        expect(steer.closest('.agent-turn-process-messages')).not.toBeNull();
        expect(document.querySelectorAll('.agent-turn')).toHaveLength(1);
      }
    }
    const unscoped = render([{ ...guidance, turnId: undefined }]);
    expect(unscoped.document.querySelector('.agent-turn')).toBeNull();
    expect(unscoped.document.querySelector('[data-message-id="steer"]')!.textContent).toContain(
      '真实引导',
    );
    // A follow-up owns a new Run and has no host-confirmed steer classification.
    // Even exact Turn ownership alone cannot absorb either ordinary user input.
    const ordinaryInputs = render([
      { ...user('unclassified'), turnId: 'run' },
      { ...user('follow-up'), turnId: 'next-run' },
      {
        id: 'next-reply',
        turnId: 'next-run',
        role: 'assistant',
        text: 'next reply',
        settled: false,
      },
    ]);
    for (const id of ['unclassified', 'follow-up'])
      expect(
        ordinaryInputs.document.querySelector(`[data-message-id="${id}"]`)!.closest('.agent-turn'),
      ).toBeNull();
    const onlyGuidance = render([guidance, thinking('run'), terminal('run', 'completed')]);
    expect(onlyGuidance.document.querySelectorAll('.agent-turn')).toHaveLength(1);
    expect(onlyGuidance.document.querySelectorAll('.agent-turn-process')).toHaveLength(1);
    expect(onlyGuidance.document.querySelectorAll('.agent-turn-status-label')).toHaveLength(1);
    expect(onlyGuidance.document.querySelector('.message.user:not([data-input-kind])')).toBeNull();
  });

  test('interleaved steers and collapsible Agent mail retain their sequence through persistence, completion and cold expansion', async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
    Object.defineProperty(dom.window.navigator, 'language', { value: 'zh-CN' });
    const keys = [
      'window',
      'document',
      'HTMLElement',
      'IS_REACT_ACT_ENVIRONMENT',
      'getComputedStyle',
      'requestAnimationFrame',
      'cancelAnimationFrame',
    ] as const;
    const originals = keys.map(
      (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
    );
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      HTMLElement: dom.window.HTMLElement,
      IS_REACT_ACT_ENVIRONMENT: true,
      getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
      requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
      cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    });
    const host = dom.window.document.getElementById('root')!,
      root = createRoot(host);
    const copied: string[] = [];
    const firstBody = '**引导一完整正文**\n\n雪🙂\n最后一行 ONE';
    const secondBody = '引导二完整正文\n\n末尾 TWO';
    const finalBody = '父轮唯一最终回复';
    const first: Message = { ...user('first'), turnId: 'run', text: '本轮首条用户输入' };
    const guide = (id: string, text: string): Message => ({
      id,
      turnId: 'run',
      inputKind: 'input.steer',
      role: 'user',
      text,
      settled: true,
    });
    const tool = (id: string, title: string): Message => ({
      id,
      turnId: 'run',
      role: 'tool',
      toolName: 'fixture.query',
      title,
      text: '读取成功',
      settled: true,
      status: 'completed',
    });
    const draw = (phase: 'sending' | 'accepted' | 'saved' | 'completed', key = 'hot') => {
      const finished = phase === 'completed';
      const steerOne: Message = {
        ...guide(phase === 'saved' || finished ? 'saved-steer-one' : 'local-steer-one', firstBody),
        ...(phase === 'sending' ? { delivery: 'sending', settled: false } : {}),
      };
      const messages: Message[] = [
        first,
        { id: 'before', turnId: 'run', role: 'assistant', text: '模型前段', settled: true },
        steerOne,
        tool('tool-a', '工具A'),
        {
          id: 'saved-agent-mail',
          turnId: 'run',
          role: 'system',
          systemKind: 'agent_message',
          text: '**子消息完整正文**\n\n邮件末行 CHILD',
          settled: true,
          agentMessage: {
            messageId: 'original-agent-mail',
            sourceSessionId: 'child-session',
            sourceExecutionId: 'mail-tool',
            name: '线索检索',
            contentComplete: true,
          },
        },
        { id: 'middle', turnId: 'run', role: 'assistant', text: '模型中段', settled: true },
        guide('saved-steer-two', secondBody),
        tool('tool-b', '工具B'),
        {
          id: 'last',
          turnId: 'run',
          role: 'assistant',
          text: finished ? finalBody : '模型后段',
          settled: finished,
          ...(finished ? { finalReply: true, copyText: finalBody } : {}),
        },
        {
          id: 'timing',
          turnId: 'run',
          role: 'system',
          systemKind: 'turn_timing',
          text: '',
          settled: finished,
          turnStartedAtMs: 1000,
          ...(finished ? { turnFinishedAtMs: 4000 } : {}),
        },
        ...(finished ? [terminal('run', 'completed')] : []),
      ];
      root.render(
        <Conversation
          key={key}
          messages={messages}
          turnActivity={{ turnId: 'run', status: finished ? 'completed' : 'running' }}
          loading={false}
          selected
          connected
          saveReading={() => {}}
          writeClipboardText={async (text) => {
            copied.push(text);
          }}
          renderMessageContent={(message) => <MessageContent text={message.text} />}
        />,
      );
    };
    const agentMail = () =>
      host.querySelector('article.agent-message[data-agent-message-id="original-agent-mail"]')!;
    const mailToggle = () => agentMail().querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    const verifyExpandedMail = () => {
      expect(mailToggle().getAttribute('aria-expanded')).toBe('true');
      expect(agentMail().querySelector('.typeset-chat strong')!.textContent).toBe('子消息完整正文');
      expect(agentMail().textContent).toContain('邮件末行 CHILD');
      expect(agentMail().querySelector('.message-meta,.message-copy,input')).toBeNull();
    };
    const verify = (finished = false) => {
      expect(host.querySelectorAll('.agent-turn')).toHaveLength(1);
      expect(host.querySelectorAll('.agent-turn-process')).toHaveLength(1);
      expect(host.querySelector('[data-message-id="first"]')!.closest('.agent-turn')).toBeNull();
      const steers = [...host.querySelectorAll('[data-input-kind="input.steer"]')];
      expect(steers).toHaveLength(2);
      for (const steer of steers)
        expect(steer.closest('.agent-turn-process-messages')).not.toBeNull();
      expect(steers[0]!.querySelector('.typeset-chat strong')!.textContent).toBe('引导一完整正文');
      expect(steers[0]!.textContent).toContain('最后一行 ONE');
      expect(steers[1]!.textContent).toContain('末尾 TWO');
      const mail = agentMail();
      expect(mail.closest('.agent-turn-process-messages')).not.toBeNull();
      expect(mail.classList.contains('user')).toBe(false);
      expect(mail.classList.contains('agent-result')).toBe(false);
      expect(mail.querySelector('.user-message-body') === null).toBe(true);
      expect(mailToggle().textContent).toBe('线索检索 Agent 来信');
      expect(mailToggle().getAttribute('aria-expanded')).toBe('false');
      expect(
        mail.querySelector('[data-slot="trace-collapsible-content"][data-state="open"]') === null,
      ).toBe(true);
      expect(host.querySelectorAll('[data-agent-message-id="original-agent-mail"]')).toHaveLength(
        1,
      );
      expect(mail.querySelector('.message-meta,.message-copy,input')).toBeNull();
      for (const input of [host.querySelector('[data-message-id="first"]')!, ...steers])
        expect(input.querySelectorAll('.user-message-body')).toHaveLength(1);
      const process = host.querySelector('.agent-turn-process-messages')!;
      expect(process.querySelectorAll('.message.assistant .message-meta')).toHaveLength(0);
      expect(host.querySelector('[data-message-id="first"] .message-meta')).not.toBeNull();
      expect(steers[1]!.querySelector('.message-meta')).not.toBeNull();
      if (finished) expect(host.querySelector('.agent-turn-final .message-meta')).not.toBeNull();
      const expected = [
        '模型前段',
        '引导一完整正文',
        '工具A',
        '线索检索 Agent 来信',
        '模型中段',
        '引导二完整正文',
        '工具B',
      ];
      const positions = expected.map((text) => process.textContent!.indexOf(text));
      expect(positions.every((value) => value >= 0)).toBe(true);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      expect(host.querySelectorAll('.agent-turn-status-label')).toHaveLength(1);
      expect(host.querySelectorAll('[aria-label="复制本轮Agent回复"]')).toHaveLength(
        finished ? 1 : 0,
      );
    };
    try {
      await act(async () => draw('sending'));
      verify();
      const process = host.querySelector('.agent-turn-process');
      await act(async () => draw('accepted'));
      verify();
      expect(host.querySelector('.agent-turn-process')).toBe(process);
      expect(agentMail().textContent).not.toContain('邮件末行 CHILD');
      await act(async () => mailToggle().click());
      verifyExpandedMail();
      await act(async () => draw('saved'));
      verifyExpandedMail();
      await act(async () => mailToggle().click());
      verify();
      expect(host.querySelector('.agent-turn-process')).toBe(process);
      expect(host.querySelector('[data-message-id="local-steer-one"]')).toBeNull();
      expect(host.querySelector('[data-message-id="saved-steer-one"]')).not.toBeNull();
      await act(async () => draw('completed'));
      expect(host.querySelectorAll('.agent-turn')).toHaveLength(1);
      expect(host.querySelector('.agent-turn-summary')!.getAttribute('aria-expanded')).toBe(
        'false',
      );
      await act(async () =>
        (host.querySelector('.agent-turn-summary') as HTMLButtonElement).click(),
      );
      verify(true);
      expect(host.querySelector('.agent-turn-status-label')!.textContent).toBe('用时 3 秒');
      await act(async () =>
        (host.querySelector('[aria-label="复制本轮Agent回复"]') as HTMLButtonElement).click(),
      );
      expect(copied).toEqual([finalBody]);
      const steerCopy = host.querySelector(
        '[data-message-id="saved-steer-one"] [aria-label="复制本轮用户消息"]',
      ) as HTMLButtonElement;
      await act(async () => steerCopy.click());
      expect(copied).toEqual([finalBody, firstBody]);
      await act(async () => draw('completed', 'cold'));
      expect(host.querySelectorAll('.agent-turn')).toHaveLength(1);
      expect(host.querySelector('.agent-turn-summary')!.getAttribute('aria-expanded')).toBe(
        'false',
      );
      await act(async () =>
        (host.querySelector('.agent-turn-summary') as HTMLButtonElement).click(),
      );
      verify(true);
      expect(agentMail().textContent).not.toContain('邮件末行 CHILD');
      await act(async () => mailToggle().click());
      verifyExpandedMail();
      await act(async () => mailToggle().click());
      verify(true);
      expect(host.querySelector('.agent-turn-status-label')!.textContent).toBe('用时 3 秒');
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });

  test('separate traces retain their own result or thinking while the Turn shows its own status', () => {
    const old: Message = {
      ...thinking('run'),
      id: 'old-thought',
      reasoningSource: 'old-model',
      settled: true,
    };
    const done: Message = {
      id: 'read',
      turnId: 'run',
      role: 'tool',
      toolName: 'read_file',
      target: 'read.txt',
      text: '',
      status: 'completed',
      settled: true,
    };
    const next: Message = { ...thinking('run'), id: 'next-thought', reasoningSource: 'next-model' };
    const boundaries: Message[] = [
      { id: 'prose', turnId: 'run', role: 'assistant', text: 'Real stage prose', settled: true },
      {
        id: 'steer',
        turnId: 'run',
        inputKind: 'input.steer',
        role: 'user',
        text: 'Original guidance',
        settled: true,
      },
      {
        id: 'mail',
        turnId: 'run',
        role: 'system',
        systemKind: 'agent_message',
        text: 'Original agent mail',
        settled: true,
      },
      {
        id: 'connection',
        turnId: 'run',
        role: 'system',
        systemKind: 'model_connection',
        text: 'Reconnecting',
        status: 'running',
        settled: false,
      },
      {
        id: 'result',
        turnId: 'run',
        role: 'system',
        systemKind: 'agent_result',
        text: 'Original child result',
        settled: true,
      },
    ];
    for (const boundary of boundaries) {
      for (const [status, executionUnconfirmed, notice] of [
        ['running', false, undefined],
        ['running', true, undefined],
        ['waiting', false, '正在等待'],
        ['cancelling', false, '正在停止'],
        ['recovery_required', false, '需要恢复'],
        ['completed', false, undefined],
        ['cancelled', false, '你已停止'],
        ['failed', false, '本轮异常结束'],
      ] as const) {
        const dom = new JSDOM(
          renderToStaticMarkup(
            <Conversation
              traceTurns
              selected
              connected
              loading={false}
              saveReading={() => {}}
              messages={[old, done, boundary, next]}
              turnActivity={{ turnId: 'run', status, executionUnconfirmed }}
              initialReading={{ top: 0, follow: false, expanded: { 'turn:run:complete': true } }}
            />,
          ),
        );
        const headings = traceHeadings(dom.window.document);
        expect(headings).toHaveLength(2);
        const thinking = status === 'running' && !executionUnconfirmed;
        expect(headings.map((heading) => heading.textContent)).toEqual([
          '已读取 1 个文件',
          thinking ? '思考中' : '已思考',
        ]);
        expect(headings[0]!.getAttribute('data-status')).not.toBe('running');
        expect(headings[1]!.getAttribute('data-status') === 'running').toBe(thinking);
        expect(
          dom.window.document.querySelector(
            status === 'waiting' || status === 'cancelling' || status === 'recovery_required'
              ? '.agent-turn-summary > [role="status"]'
              : '.conversation-trace-turn > .conversation-turn-notice',
          )?.textContent,
        ).toBe(notice);
        expect(dom.window.document.body.textContent).not.toContain('PRIVATE REASONING');
        dom.window.close();
      }
    }
  });

  test('a non-tail trace preserves its own active tool without lending activity to settled siblings', () => {
    const pending: Message = {
      id: 'read',
      turnId: 'run',
      role: 'tool',
      toolName: 'read_file',
      text: '',
      status: 'running',
      settled: false,
    };
    for (const splitEntry of [false, true]) {
      for (const status of ['running', 'completed', 'cancelled', 'unknown'] as const) {
        const tool = { ...pending, status, settled: status !== 'running' };
        const boundary: Message = splitEntry
          ? {
              id: 'result',
              turnId: 'run',
              role: 'system',
              systemKind: 'agent_result',
              text: 'Child result',
              settled: true,
            }
          : { id: 'stage', turnId: 'run', role: 'assistant', text: 'Stage prose', settled: true };
        for (const executionUnconfirmed of [false, true]) {
          const dom = new JSDOM(
            renderToStaticMarkup(
              <Conversation
                traceTurns
                selected
                connected
                loading={false}
                saveReading={() => {}}
                messages={[tool, boundary, { ...thinking('run'), id: 'next-thought' }]}
                turnActivity={{ turnId: 'run', status: 'running', executionUnconfirmed }}
              />,
            ),
          );
          const headings = traceHeadings(dom.window.document);
          expect(headings).toHaveLength(2);
          expect(headings[0]!.getAttribute('data-status') === 'running').toBe(
            status === 'running' && !executionUnconfirmed,
          );
          expect(headings[0]!.textContent).not.toMatch(/正在回复|正在思考/);
          if (status !== 'completed') expect(headings[0]!.textContent).not.toContain('读取了');
          dom.window.close();
        }
      }
    }
  });

  test('tool handoff retains the latest message until a reply or terminal ends the trace', () => {
    const done: Message = {
      id: 'read',
      turnId: 'run',
      role: 'tool',
      toolName: 'read_file',
      target: 'notes.md',
      text: '',
      status: 'completed',
      settled: true,
    };
    const lastTool: Message = {
      ...done,
      id: 'second-shell',
      toolName: 'shell_execute',
      target: '查看第二条输出',
      shell: { operation: 'execute', jobStatus: 'succeeded', commandPreview: 'printf second' },
    };
    const pending: Message = { ...thinking('run'), text: '', tracePending: 'tool' };
    const reply: Message = {
      id: 'prose',
      turnId: 'run',
      role: 'assistant',
      text: 'Streaming reply',
      settled: false,
      streaming: true,
    };
    for (const [status, tail, expected, showProgress] of [
      ['running', pending, '已运行 printf second', true],
      ['waiting', pending, '已运行 printf second', false],
      ['cancelling', pending, '已运行 printf second', false],
      ['running', reply, '已读取 1 个文件 · 已运行 1 条命令', false],
      ['completed', pending, '已读取 1 个文件 · 已运行 1 条命令', false],
    ] as const) {
      const dom = new JSDOM(
        renderToStaticMarkup(
          <Conversation
            traceTurns
            messages={[done, { ...done, id: 'shell', toolName: 'shell_execute' }, lastTool, tail]}
            selected
            connected
            loading={false}
            saveReading={() => {}}
            turnActivity={{ turnId: 'run', status }}
            initialReading={{ top: 0, follow: false, expanded: { 'turn:run:complete': true } }}
          />,
        ),
      );
      const heading = dom.window.document.querySelector('.conversation-trace > button')!;
      expect(heading.textContent).toBe(expected);
      expect(heading.querySelector('[data-status="running"]')).toBeNull();
      expect(heading.querySelector('.conversation-trace-progress')).toBeNull();
      expect(heading.getAttribute('aria-description') === '进行中').toBe(showProgress);
      expect(heading.querySelector('[data-moving]')).toBeNull();
      const continuing = tail === pending && (status === 'running' || status === 'waiting');
      expect(heading.closest('.conversation-trace')!.hasAttribute('data-chain-active')).toBe(
        continuing,
      );
      expect(heading.querySelector('svg')!.getAttribute('data-tool-glyph')).toBe(
        tail === pending && status !== 'completed' ? 'shell' : 'read',
      );
      dom.window.close();
    }
  });

  test('cancelling after a successful observation cannot flash completed between handoff and the stop receipt', async () => {
    await withConversationRoot(async (host, root) => {
      const messages: Message[] = [
        {
          id: 'browser',
          role: 'tool',
          turnId: 'run',
          toolName: 'browser_execute',
          text: '',
          status: 'completed',
          settled: true,
        },
      ];
      const draw = (
        control: 'active' | 'released',
        status: 'running' | 'cancelling' | 'cancelled',
      ) =>
        act(async () => {
          root.render(
            <BrowserTasksContext
              value={
                new Map([
                  [
                    'run',
                    { title: 'Original', sequence: 1, controlled: control === 'active', control },
                  ],
                ])
              }
            >
              <Conversation
                traceTurns
                selected
                connected
                loading={false}
                messages={messages}
                saveReading={() => {}}
                turnActivity={{ turnId: 'run', status }}
              />
            </BrowserTasksContext>,
          );
        });
      await draw('active', 'running');
      const card = host.querySelector('.browser-task-card')!;
      const label = () => card.querySelector('.browser-task-status')!.textContent;
      expect(label()).toBe('Agent 正在操作');
      await draw('released', 'cancelling');
      expect(label()).toBe('进行中');
      await draw('released', 'cancelled');
      expect(label()).toBe('已停止');
      expect(host.querySelector('.browser-task-card')).toBe(card);
    });
  });
}
